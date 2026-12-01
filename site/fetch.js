/* =========================================================================
 * fetch.js — Sleeper API ingest + dataset construction.  [v4]
 *
 * Everything the scoring engine needs is built here, live, from the public
 * Sleeper API (no auth). Produces a normalized "dataset" object consumed by
 * scoring.js. No scoring logic lives in this file.
 *
 * Carried over from v3 (unchanged, validated):
 *   - Fantasy points are computed from the league's own scoring_settings,
 *     never taken from Sleeper's precomputed pts_ppr/pts_half_ppr fields.
 *   - "played" = the stats entry has gp >= 1.
 *   - Ownership windows are reconstructed by walking the FULL transaction
 *     log (trades + waivers + free agents), reconciled against current
 *     rosters, so waiver moves between trades don't break lineage.
 *   - drops is the authoritative "who gave up what" map in multi-team trades.
 *
 * New in v5.1:
 *   - The season chain also walks FORWARD, so last year's ID finds this
 *     year's league. findUserLeagues() accepts a Sleeper username.
 *
 * New in v4:
 *   - SEASON CHAIN. previous_league_id is walked backward so the caller can
 *     analyze a completed season instead of whatever season the pasted ID
 *     happens to point at. Pasting an ID in September no longer yields an
 *     empty report.
 *   - WEEK 0 TRANSACTIONS. Dynasty offseason and draft-day trades live at
 *     week 0 and were previously never fetched.
 *   - TRADE DEDUPLICATION. Sleeper can hold two distinct transaction_ids
 *     with identical (leg, adds, drops) when a commissioner reverses and
 *     re-processes a deal. Verified live in Cam's League 2024.
 *   - TRUE CHAMPIONSHIP WEEK from the winners bracket, replacing a
 *     hardcoded week 17. Leagues with shorter playoffs were folding phantom
 *     playoff-weighted weeks into every grade.
 *   - STARTERS. starters / starters_points per roster-week, which the
 *     Realized Value axis is built on. v3 fetched these rows and discarded
 *     the starter fields.
 *   - DRAFT RESULTS + FAAB BUDGET, for pick and FAAB valuation.
 * ========================================================================= */
(function (global) {
  'use strict';

  const API = 'https://api.sleeper.app/v1';
  const LAST_WEEK = 18;              // upper bound we ever ask Sleeper about
  const SKILL = ['QB', 'RB', 'WR', 'TE'];

  // In-memory caches. The ~10MB player dump is fetched once per session and
  // reused across leagues; datasets are cached per league id.
  let _playersCache = null;          // { pid: {name, position} }
  let _stateCache = null;
  const MIN_LIVE_WEEKS = 3;           // v5.0: see defaultSeason            // /state/nfl
  const _datasetCache = new Map();   // leagueId -> dataset
  const _chainCache = new Map();     // leagueId -> [{leagueId, season, ...}]

  // ------------------------------------------------------------------ http

  // A load fans out ~60 requests; one dropped connection or a brief 429/5xx
  // used to fail the whole report. Retry those a bounded number of times
  // with exponential backoff, and never let a hung request hang the page.
  const HTTP_ATTEMPTS = 3;
  const HTTP_BASE_MS = 400;
  const HTTP_TIMEOUT_MS = 20000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const timeoutSignal = (ms) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(ms) : undefined);
  const retryable = (status) => status === 429 || status >= 500;

  async function getJSON(url, what, opts) {
    const o = opts || {};
    const attempts = o.attempts || HTTP_ATTEMPTS;
    const baseMs = o.baseMs !== undefined ? o.baseMs : HTTP_BASE_MS;
    for (let i = 0; ; i++) {
      const last = i >= attempts - 1;
      let res;
      try {
        res = await fetch(url, { signal: timeoutSignal(o.timeoutMs || HTTP_TIMEOUT_MS) });
      } catch (e) {
        if (!last) { await sleep(baseMs * 2 ** i); continue; }
        const err = new Error(`Couldn't reach Sleeper while loading ${what}. Check your connection and try again.`);
        err.kind = 'network';
        throw err;
      }
      if (res.status === 404) {
        const err = new Error(`Sleeper returned nothing for ${what}.`);
        err.kind = 'notfound';
        throw err;
      }
      if (!res.ok) {
        if (!last && retryable(res.status)) { await sleep(baseMs * 2 ** i); continue; }
        const err = new Error(`Sleeper answered ${res.status} while loading ${what}.`);
        err.kind = 'http';
        throw err;
      }
      return res.json();
    }
  }

  // A GET whose failure is not fatal — used for the optional extras (draft
  // results, winners bracket) where a missing answer just means we fall back.
  async function getSoft(url) {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      return null;
    }
  }

  // -------------------------------------------------------------- players

  async function fetchPlayers(onProgress) {
    if (_playersCache) return _playersCache;
    onProgress({ stage: 'players', detail: 'Downloading the NFL player directory (~10MB, one time)…' });
    const raw = await getJSON(`${API}/players/nfl`, 'the NFL player directory');
    const out = {};
    for (const pid of Object.keys(raw)) {
      const p = raw[pid] || {};
      const name = p.full_name ||
        [p.first_name, p.last_name].filter(Boolean).join(' ') || pid;
      out[pid] = { name, position: p.position || 'UNK' };
    }
    _playersCache = out;
    return out;
  }

  async function nflState() {
    if (_stateCache) return _stateCache;
    _stateCache = await getSoft(`${API}/state/nfl`) || {};
    return _stateCache;
  }

  // ------------------------------------------------------ points from stats

  // Sum stat * weight over the league's scoring_settings. Only stats that
  // actually appear in the entry contribute. Rounded to 2 decimals, matching
  // the validated pipeline (CeeDee Lamb wk1 2025, 7 rec / 110 yd @ 0.5 PPR
  // = 14.5).
  function pointsFor(statEntry, scoring) {
    let total = 0;
    for (const key in scoring) {
      const v = statEntry[key];
      if (typeof v === 'number' && v !== 0) total += v * scoring[key];
    }
    return Math.round(total * 100) / 100;
  }

  // ------------------------------------------------------- week boundaries

  /**
   * NFL week 1 kicks off on the Thursday after Labor Day (the first Monday
   * of September). This has held every season since 2002 and lets a past
   * season's week boundaries be computed without a lookup.
   */
  function kickoffThursday(season) {
    const sept1 = new Date(Date.UTC(Number(season), 8, 1));
    const laborDay = 1 + ((8 - sept1.getUTCDay()) % 7);   // first Monday
    return Date.UTC(Number(season), 8, laborDay + 3);
  }

  /**
   * The week a transaction actually takes effect for scoring.
   *
   * Sleeper stamps a transaction with the league's current `leg`, and the
   * leg does not roll over until Tuesday night / Wednesday. A trade
   * processed on Tuesday after Monday Night Football therefore carries the
   * week that just FINISHED, and v4.3 scored that week's games — already
   * played, already started by the previous owner — for the new owner.
   * (Verified: the reference league's opening trade, Sept 9 2025, credited
   * Nacua's week-1 game to a roster that did not own him yet.)
   *
   * Rule: if the transaction was created after that week's Monday-night
   * window closed (Tuesday 09:00 UTC, i.e. 5am Eastern), it takes effect
   * the following week. Mid-week trades (Friday, Saturday) are left on the
   * leg Sleeper gave them — those are ambiguous player by player.
   */
  /**
   * v5.0 — the last week whose games are ALL final, by the calendar. A week
   * is over once its Monday-night window closes (Tuesday 09:00 UTC — the same
   * cutoff effectiveWeek uses). Sleeper's stats endpoint reports a week as
   * soon as Thursday's game is in, so gp alone counted half-played weeks
   * mid-season. Returns 99 for any season that is plainly over.
   */
  function lastFinalWeek(season, nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const k = kickoffThursday(season);
    const tue = 5 * 86400000 + 9 * 3600000;
    if (now < k + tue) return 0;
    return Math.min(99, Math.floor((now - k - tue) / (7 * 86400000)) + 1);
  }

  /**
   * The last week worth asking Sleeper about. A finished season gets every
   * week; an unfinished one stops at the week now being played, instead of
   * firing ~50 requests for weeks that haven't happened.
   */
  function fetchWeekCap(league, nowMs) {
    if (!league || league.status === 'complete') return LAST_WEEK;
    return Math.min(LAST_WEEK, lastFinalWeek(league.season, nowMs) + 1);
  }

  function effectiveWeek(leg, createdMs, season) {
    if (typeof leg !== 'number' || leg < 1 || !createdMs) return leg;
    const weekStart = kickoffThursday(season) + (leg - 1) * 7 * 86400000;
    const tuesdayCutoff = weekStart + 5 * 86400000 + 9 * 3600000;
    return createdMs >= tuesdayCutoff ? leg + 1 : leg;
  }

  // --------------------------------------------------------- season chain

  /**
   * Walk previous_league_id backward from a pasted id and return every season
   * of that league, newest first. Each entry carries enough to render a
   * season picker without a second round trip.
   *
   * This exists because league.season for any id pasted mid-offseason (or in
   * the opening weeks of a season) points at a season with no played games,
   * which produced a silent blank report in v3.
   */
  async function loadSeasonChain(leagueId, onProgress) {
    leagueId = String(leagueId).trim();
    if (_chainCache.has(leagueId)) return _chainCache.get(leagueId);
    onProgress = onProgress || (() => {});

    const state = await nflState();
    const currentSeason = String(state.season || '');

    const chain = [];
    const seen = new Set();
    let id = leagueId;
    // Hard stop at 20 hops; a Sleeper league chain is never that long, and a
    // corrupt previous_league_id must not spin forever.
    for (let hop = 0; hop < 20 && id && !seen.has(id); hop++) {
      seen.add(id);
      onProgress({ stage: 'chain', detail: hop === 0 ? 'Looking up the league…' : 'Finding earlier seasons…' });
      let lg;
      try {
        lg = await getJSON(`${API}/league/${id}`, 'the league');
      } catch (e) {
        if (hop === 0) {
          if (e.kind === 'notfound') {
            e.message = `Sleeper has no league with ID ${id}. Double-check the number — it's in the league's URL on sleeper.com.`;
          }
          throw e;
        }
        break; // an earlier season went missing; keep what we have
      }
      if (!lg || !lg.league_id) {
        if (hop === 0) {
          const err = new Error(`Sleeper has no league with ID ${id}. Double-check the number.`);
          err.kind = 'notfound';
          throw err;
        }
        break;
      }
      // v5.2: a Sleeper league for another sport (NBA, LoL…) has the same
      // ID shape. Say so instead of grading it as football.
      if (hop === 0 && lg.sport && lg.sport !== 'nfl') {
        const err = new Error(`That's a Sleeper ${lg.sport} league.`);
        err.kind = 'sport';
        err.sport = lg.sport;
        throw err;
      }
      chain.push(chainEntry(lg, currentSeason));
      id = lg.previous_league_id ? String(lg.previous_league_id) : null;
    }

    // v5.1: walk FORWARD too. Pasting last year's ID (a bookmark, an old
    // share link) used to strand people in that season — the live one never
    // showed up in the picker. Failure here is never fatal.
    try {
      const newer = await findNewerSeasons(chain[0], newestSeason(state), onProgress, currentSeason);
      if (newer.length) chain.unshift(...newer);
    } catch (e) { /* keep the backward chain */ }

    _chainCache.set(leagueId, chain);
    return chain;
  }

  function chainEntry(lg, currentSeason) {
    return {
      leagueId: String(lg.league_id),
      season: String(lg.season),
      name: lg.name,
      status: lg.status,
      // "Playable" means there is a real chance this season has games in it.
      // A season Sleeper still calls pre_draft/drafting has nothing to grade.
      complete: lg.status === 'complete',
      // A renewed league for next year (offseason) counts as current too.
      isCurrentSeason: Number(lg.season) >= Number(currentSeason),
      // v5.0: in_season / post_season means real games have been played.
      live: lg.status === 'in_season' || lg.status === 'post_season',
      finalWeeks: lg.status === 'complete' ? 99 : lastFinalWeek(lg.season),
      // v5.5: title game already final, even if Sleeper hasn't flipped the
      // status to complete yet. Labels only; the report itself decides from
      // the real bracket (championshipWeek) once it loads.
      over: seasonOver(lg),
    };
  }

  /**
   * v5.5 — is this league's title game final by the calendar? Estimated from
   * settings alone (no bracket fetch), for the season picker and the
   * username league list. 6 or 8 playoff teams = 3 rounds, 4 = 2, 10+ = 4.
   */
  function estTitleWeek(settings) {
    const st = settings || {};
    const n = st.playoff_teams || 6;
    const rounds = n <= 2 ? 1 : n <= 4 ? 2 : n <= 8 ? 3 : 4;
    const wk = roundWeeks(st.playoff_week_start || 15, st.playoff_round_type || 0, rounds, rounds);
    return wk[wk.length - 1];
  }
  function seasonOver(lg, nowMs) {
    if (!lg) return false;
    if (lg.status === 'complete') return true;
    if (lg.status !== 'in_season' && lg.status !== 'post_season') return false;
    return lastFinalWeek(lg.season, nowMs) >= estTitleWeek(lg.settings);
  }

  // The newest season Sleeper has leagues for. In the offseason
  // league_create_season runs a year ahead of season (renewed leagues).
  function newestSeason(state) {
    const a = Number(state.season) || 0;
    const b = Number(state.league_create_season) || 0;
    return String(Math.max(a, b) || new Date().getUTCFullYear());
  }

  /**
   * v5.1: find the seasons AFTER `newest` (renewals point back at it through
   * previous_league_id, but nothing points forward). Sleeper has no
   * "next league" endpoint, so ask a few of the league's managers which
   * leagues they're in next season and pick the one that names this league
   * as its predecessor. Commissioner first — they're the one who renewed it.
   * Returns newest-first entries, possibly empty.
   */
  async function findNewerSeasons(newest, ceiling, onProgress, currentSeason) {
    onProgress = onProgress || (() => {});
    currentSeason = currentSeason || ceiling;
    const out = [];
    let cur = newest;
    for (let hop = 0; hop < 5 && cur && Number(cur.season) < Number(ceiling); hop++) {
      const nextSeason = String(Number(cur.season) + 1);
      onProgress({ stage: 'chain', detail: `Checking for a ${nextSeason} season…` });
      const users = (await getSoft(`${API}/league/${cur.leagueId}/users`)) || [];
      users.sort((a, b) => (b.is_owner ? 1 : 0) - (a.is_owner ? 1 : 0));
      // v5.6: the first 4 managers usually answer it (commissioner first).
      // If none of them came back for the new season, ask the rest, a few at
      // a time, instead of giving up — a league that swapped out its
      // commissioner and a few managers still renews.
      const everyone = users.filter((u) => u && u.user_id);
      let found = null;
      for (let i = 0; i < everyone.length && !found; i += (i === 0 ? 4 : 6)) {
        const ask = everyone.slice(i, i + (i === 0 ? 4 : 6));
        const lists = await Promise.all(ask.map((u) =>
          getSoft(`${API}/user/${u.user_id}/leagues/nfl/${nextSeason}`)));
        for (const lgs of lists) {
          found = (lgs || []).find((l) => l && String(l.previous_league_id) === cur.leagueId);
          if (found) break;
        }
      }
      if (!found) break;
      const entry = chainEntry(found, currentSeason);
      out.unshift(entry);
      cur = entry;
    }
    return out;
  }

  /**
   * v5.2: a long number that isn't a league. People paste their user ID or a
   * draft link (sleeper.com/draft/nfl/<id>) about as often as a league link.
   * Returns { kind: 'user', username } | { kind: 'draft', leagueId } | null.
   */
  async function identifyId(id) {
    id = String(id).trim();
    const user = await getSoft(`${API}/user/${id}`);
    if (user && user.user_id) return { kind: 'user', username: user.username || user.display_name };
    const draft = await getSoft(`${API}/draft/${id}`);
    if (draft && draft.league_id) return { kind: 'draft', leagueId: String(draft.league_id) };
    return null;
  }

  /**
   * v5.1: a Sleeper username instead of a league ID. Returns the user and
   * their NFL leagues for the newest season (falling back one season if
   * they're not in any yet). Nothing is stored; these are the same public
   * endpoints the rest of the app uses.
   */
  async function findUserLeagues(username, onProgress) {
    onProgress = onProgress || (() => {});
    const name = String(username).trim().replace(/^@/, '');
    onProgress({ stage: 'chain', detail: `Looking up ${name}…` });
    const user = await getJSON(`${API}/user/${encodeURIComponent(name)}`, 'that username')
      .catch((e) => { if (e.kind === 'notfound') return null; throw e; });
    if (!user || !user.user_id) {
      const err = new Error('no user');
      err.kind = 'nouser';
      err.username = name;
      throw err;
    }
    const state = await nflState();
    const newest = Number(newestSeason(state));
    let season = newest;
    let leagues = [];
    for (const s of [newest, newest - 1]) {
      onProgress({ stage: 'chain', detail: `Finding ${user.display_name || name}’s ${s} leagues…` });
      leagues = (await getJSON(`${API}/user/${user.user_id}/leagues/nfl/${s}`, 'their leagues')) || [];
      season = s;
      if (leagues.length) break;
    }
    return {
      username: user.display_name || user.username || name,
      season: String(season),
      leagues: leagues.map((l) => ({
        leagueId: String(l.league_id),
        name: l.name,
        season: String(l.season),
        status: l.status,
        teams: l.total_rosters,
        live: l.status === 'in_season' || l.status === 'post_season',
        finalWeeks: l.status === 'complete' ? 99 : lastFinalWeek(l.season),
        over: seasonOver(l),
      })).sort((a, b) => String(a.name).localeCompare(String(b.name))),
    };
  }

  /**
   * Which season should we analyze by default? The most recent COMPLETE one;
   * failing that the most recent one that isn't the current (unplayed)
   * season; failing that whatever was pasted.
   */
  function defaultSeason(chain) {
    if (!chain || !chain.length) return null;
    // v5.0: mid-season, the season people are arguing about is THIS one.
    // Default to it once at least MIN_LIVE_WEEKS are final (otherwise every
    // trade would be ungraded and last year is the better first look).
    const live = chain.find((c) => c.live && !c.complete && c.finalWeeks >= MIN_LIVE_WEEKS);
    if (live) return live;
    const done = chain.find((c) => c.complete);
    if (done) return done;
    const notCurrent = chain.find((c) => !c.isCurrentSeason);
    if (notCurrent) return notCurrent;
    return chain[0];
  }

  // ------------------------------------------------- ownership reconstruction

  /**
   * Build ownership windows per player from the completed transaction log,
   * reconciled against current rosters.
   *
   * Window semantics (identical to the validated pipeline):
   *   - an add (trade/waiver/free agent) opens a window at that
   *     transaction's week;
   *   - a drop closes the open window at that transaction's week
   *     (inclusive — the drop week still belongs to the closing window);
   *   - a player whose FIRST tracked event gives him up from roster R gets a
   *     synthetic "owned since week 1 or earlier" window for R;
   *   - a player on a current roster with no transactions at all was held
   *     all season.
   */
  function buildOwnership(transactions, currentRosterPlayers, maxWeek) {
    const events = new Map(); // pid -> [{ts, week, kind:'add'|'drop', roster}]
    const push = (pid, ev) => {
      if (!events.has(pid)) events.set(pid, []);
      events.get(pid).push(ev);
    };

    for (const tx of transactions) {
      if (tx.status !== 'complete') continue;
      if (!['trade', 'waiver', 'free_agent'].includes(tx.type)) continue;
      const ts = tx.created, week = tx.week;
      if (tx.drops) {
        for (const pid in tx.drops) {
          push(pid, { ts, week, kind: 'drop', roster: tx.drops[pid], txType: tx.type });
        }
      }
      if (tx.adds) {
        for (const pid in tx.adds) {
          push(pid, { ts, week, kind: 'add', roster: tx.adds[pid], txType: tx.type });
        }
      }
    }

    // pid -> [[rosterId, startWeek, endWeek, endKind, startKind], ...]
    // endKind records HOW the window closed: 'season' (still on that roster
    // at the end of the scoring window), 'trade' (flipped on) or 'drop'
    // (cut). Index 3 is DISPLAY ONLY — no grade reads it, and every existing
    // consumer destructures or indexes 0..2, so appending it is inert.
    // startKind (index 4) records how the window OPENED: 'trade', 'waiver',
    // 'free_agent', or 'initial' (held since before the log starts). The FAAB
    // anchor reads it so a traded-in star never counts as a waiver pickup.
    const windows = {};
    const addWindow = (pid, rosterId, sw, ew, endKind, startKind) => {
      if (!windows[pid]) windows[pid] = [];
      windows[pid].push([rosterId, sw, ew, endKind || null, startKind || 'initial']);
    };

    for (const [pid, evs] of events) {
      // drops sort before adds at the same timestamp so a trade closes the
      // old window before opening the new one.
      evs.sort((a, b) => a.ts - b.ts || (a.kind === 'drop' ? -1 : 1) - (b.kind === 'drop' ? -1 : 1));
      let open = null; // {roster, sw}
      for (const ev of evs) {
        if (ev.kind === 'drop') {
          const endKind = ev.txType === 'trade' ? 'trade' : 'drop';
          if (open) {
            addWindow(pid, open.roster, open.sw, ev.week, endKind, open.startKind);
            open = null;
          } else {
            // First tracked event gives this player up: he was owned by that
            // roster since week 1 or earlier. A week-0 (offseason) give-up
            // means he was never held in-season, so no [r, 1, 0] span.
            if (ev.week >= 1) addWindow(pid, ev.roster, 1, ev.week, endKind, 'initial');
          }
        } else { // add
          if (open) addWindow(pid, open.roster, open.sw, ev.week, null, open.startKind); // defensive
          open = { roster: ev.roster, sw: ev.week, startKind: ev.txType };
        }
      }
      if (open) addWindow(pid, open.roster, open.sw, maxWeek, 'season', open.startKind);
    }

    // Players on current rosters that never appear in the log: held all season.
    for (const rosterId in currentRosterPlayers) {
      for (const pid of currentRosterPlayers[rosterId]) {
        if (!events.has(pid)) addWindow(pid, Number(rosterId), 1, maxWeek, 'season', 'initial');
      }
    }
    return windows;
  }

  // ------------------------------------------------------- trade dedup

  /**
   * Two completed trades with identical (week, adds, drops) are the same deal
   * recorded twice — a commissioner reversal and re-process. Keep the latest
   * by created timestamp.
   *
   * Verified live: Cam's League 2024 holds transaction_ids
   * 1142902763026800640 and 1143971100360261632, both leg 3, both complete,
   * with byte-identical adds and drops. v3 counted the deal twice and
   * doubled that roster's season ledger entry.
   */
  function dedupeTrades(trades) {
    const byKey = new Map();
    const dropped = [];
    for (const t of trades) {
      const key = JSON.stringify([
        t.week,
        Object.entries(t.adds || {}).sort(),
        Object.entries(t.drops || {}).sort(),
        // Pick-only and FAAB-only trades have no adds/drops; without these
        // two distinct deals in one week would collide and one be dropped.
        (t.picks || [])
          .map((p) => [p.season, p.round, p.roster_id, p.previous_owner_id, p.owner_id])
          .map((p) => JSON.stringify(p)).sort(),
        (t.faab || [])
          .map((f) => [f.sender, f.receiver, f.amount])
          .map((f) => JSON.stringify(f)).sort(),
      ]);
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, t);
      } else if ((t.created || 0) > (prev.created || 0)) {
        dropped.push(prev.id);
        byKey.set(key, t);
      } else {
        dropped.push(t.id);
      }
    }
    return { trades: [...byKey.values()], dropped };
  }

  // -------------------------------------------------- playoff structure

  /**
   * The week the league's title game is actually played.
   *
   * v3 hardcoded week 17, which happens to be right for a 6-team playoff
   * starting week 15 (the reference league) and wrong for everything else. A
   * 4-team playoff starting week 15 ends week 16; a 6-team playoff starting
   * week 14 ends week 16. Those leagues were being graded on one to three
   * weeks that never happened, all of them playoff-weighted.
   *
   * round_type 0 = one week per round; 1 = a two-week championship round
   * only; 2 = two weeks for every round. (v4.0 treated 1 like 2, which put
   * the title game a week late in leagues that only stretch the final.)
   */
  function bracketRounds(bracket) {
    let rounds = 0;
    if (Array.isArray(bracket)) {
      for (const m of bracket) {
        if (m && typeof m.r === 'number') rounds = Math.max(rounds, m.r);
      }
    }
    return rounds || 3;                            // conservative fallback
  }

  /** The NFL weeks a given playoff round spans, e.g. [15] or [16, 17]. */
  function roundWeeks(playoffStart, roundType, round, rounds) {
    const type = roundType || 0;
    let start = playoffStart;
    for (let r = 1; r < round; r++) {
      start += (type === 2 || (type === 1 && r === rounds)) ? 2 : 1;
    }
    const len = (type === 2 || (type === 1 && round === rounds)) ? 2 : 1;
    const out = [];
    for (let i = 0; i < len; i++) out.push(start + i);
    return out;
  }

  function championshipWeek(bracket, playoffStart, roundType, settings) {
    // No bracket yet (pre-playoffs, or the fetch failed): the league's own
    // playoff settings say how many rounds there are; the 3-round fallback
    // put a 4-team league's title game a week late.
    if ((!Array.isArray(bracket) || !bracket.length) && settings) return estTitleWeek(settings);
    const rounds = bracketRounds(bracket);
    const last = roundWeeks(playoffStart, roundType, rounds, rounds);
    return last[last.length - 1];
  }

  // ------------------------------------------------------------- main entry

  /**
   * Fetch and normalize everything for one league-season.
   *
   * opts.season — analyze this season of the league chain instead of the
   * season the pasted id points at. Omit to let the chain pick the most
   * recent completed season.
   *
   * onProgress({stage, detail, done, total}) is called throughout.
   */
  async function loadLeague(leagueId, onProgress, opts) {
    onProgress = onProgress || (() => {});
    opts = opts || {};
    leagueId = String(leagueId).trim();
    if (!/^\d{5,25}$/.test(leagueId)) {
      const err = new Error('That doesn’t look like a Sleeper league ID — it should be a long number, like 1256669489072721920.');
      err.kind = 'badinput';
      throw err;
    }

    // --- resolve which season we are actually analyzing -------------------
    const chain = await loadSeasonChain(leagueId, onProgress);
    let target;
    if (opts.season) {
      target = chain.find((c) => c.season === String(opts.season) || c.leagueId === String(opts.season));
    }
    if (!target) target = defaultSeason(chain);
    if (!target) {
      const err = new Error(`Sleeper has no league with ID ${leagueId}.`);
      err.kind = 'notfound';
      throw err;
    }
    const targetId = target.leagueId;

    if (_datasetCache.has(targetId)) return _datasetCache.get(targetId);

    onProgress({ stage: 'league', detail: `Pulling ${target.name} (${target.season})…` });
    const league = await getJSON(`${API}/league/${targetId}`, 'the league');
    const season = league.season;
    const settings = league.settings || {};

    const playersPromise = fetchPlayers(onProgress);

    const [rosters, users] = await Promise.all([
      getJSON(`${API}/league/${targetId}/rosters`, 'the rosters'),
      getJSON(`${API}/league/${targetId}/users`, 'the managers'),
    ]);

    const lastFetchWeek = fetchWeekCap(league, opts.now);

    // Transactions: per-week endpoint. WEEK 0 IS INCLUDED — dynasty offseason
    // and draft-day trades live there and v3 never asked for them.
    let txDone = 0;
    const txWeeks = await Promise.all(
      range(0, lastFetchWeek).map((w) =>
        getJSON(`${API}/league/${targetId}/transactions/${w}`, `week ${w} transactions`)
          .then((txs) => {
            txDone++;
            onProgress({ stage: 'transactions', detail: `Pulling transactions, ${txDone} of ${lastFetchWeek + 1}…`, done: txDone, total: lastFetchWeek + 1 });
            return (txs || []).map((t) => ({
              id: t.transaction_id,
              type: t.type,
              status: t.status,
              created: t.created,
              // leg 0 is a legitimate offseason week; only fall back to the
              // request week when leg is missing entirely. Then shift any
              // transaction made after that week's games to the next week.
              week: effectiveWeek((typeof t.leg === 'number') ? t.leg : w, t.created, season),
              leg: (typeof t.leg === 'number') ? t.leg : w,
              adds: t.adds || null,
              drops: t.drops || null,
              faab: t.waiver_budget || [],
              picks: t.draft_picks || [],
            }));
          })
      )
    );
    const transactions = txWeeks.flat();

    // Weekly head-to-head matchups. STARTERS ARE KEPT NOW — Realized Value
    // is built on which players were actually in the lineup, and v3 threw
    // these fields away after using the row totals for the timelapse.
    let muDone = 0;
    const matchupWeeks = await Promise.all(
      range(1, lastFetchWeek).map((w) =>
        getJSON(`${API}/league/${targetId}/matchups/${w}`, `week ${w} matchups`)
          .then((rows) => {
            muDone++;
            onProgress({ stage: 'matchups', detail: `Pulling matchups, week ${muDone} of ${lastFetchWeek}…`, done: muDone, total: lastFetchWeek });
            return {
              week: w,
              rows: (rows || []).map((r) => {
                const starters = r.starters || [];
                const spts = r.starters_points || [];
                const started = {};
                for (let i = 0; i < starters.length; i++) {
                  const pid = starters[i];
                  if (pid && pid !== '0') started[pid] = typeof spts[i] === 'number' ? spts[i] : 0;
                }
                return {
                  rosterId: r.roster_id,
                  matchupId: r.matchup_id,
                  points: typeof r.custom_points === 'number' ? r.custom_points
                    : (typeof r.points === 'number' ? r.points : 0),
                  started,
                };
              }),
            };
          })
      )
    );

    // Weekly stats for every player.
    let stDone = 0;
    const statWeeks = await Promise.all(
      range(1, lastFetchWeek).map((w) =>
        getJSON(`${API}/stats/nfl/regular/${season}/${w}`, `week ${w} stats`)
          .then((s) => {
            stDone++;
            onProgress({ stage: 'stats', detail: `Pulling player stats, week ${stDone} of ${lastFetchWeek}…`, done: stDone, total: lastFetchWeek });
            return { week: w, stats: s || {} };
          })
      )
    );

    // Draft results, for pick valuation. Soft — a league with no reachable
    // draft just falls back to the pooled curve in scoring.js.
    const drafts = await getSoft(`${API}/league/${targetId}/drafts`);
    let draftPicks = null, draftMeta = null;
    if (Array.isArray(drafts) && drafts.length) {
      const d0 = drafts[0];
      draftMeta = {
        draftId: d0.draft_id,
        type: d0.type,
        rounds: (d0.settings && d0.settings.rounds) || null,
        season: d0.season,
        slotToRoster: null,
      };
      // slot_to_roster_id lives on the single-draft endpoint, not the list.
      // It maps a traded pick's original owner to its exact draft slot.
      const full = await getSoft(`${API}/draft/${d0.draft_id}`);
      if (full && full.slot_to_roster_id) draftMeta.slotToRoster = full.slot_to_roster_id;
      const picks = await getSoft(`${API}/draft/${d0.draft_id}/picks`);
      if (Array.isArray(picks)) {
        draftPicks = picks.map((p) => ({
          round: p.round, pickNo: p.pick_no, draftSlot: p.draft_slot,
          pid: p.player_id, rosterId: p.roster_id,
        }));
      }
    }

    const bracket = await getSoft(`${API}/league/${targetId}/winners_bracket`);

    const players = await playersPromise;
    onProgress({ stage: 'compute', detail: 'Scoring every player-week with this league’s own settings…' });

    // --- points / played / positions ------------------------------------
    const scoring = league.scoring_settings || {};
    const pts = {};     // pid -> {week: points}
    const played = {};  // pid -> {week: bool}
    const pos = {};     // pid -> position
    let lastScoredWeek = 0;

    for (const { week, stats } of statWeeks) {
      let any = false;
      for (const pid in stats) {
        const entry = stats[pid];
        if (!entry || typeof entry !== 'object') continue;
        any = true;
        if (!pts[pid]) { pts[pid] = {}; played[pid] = {}; }
        pts[pid][week] = pointsFor(entry, scoring);
        played[pid][week] = typeof entry.gp === 'number' && entry.gp >= 1;
        if (pos[pid] === undefined) {
          pos[pid] = (players[pid] && players[pid].position) || 'UNK';
        }
      }
      if (any) lastScoredWeek = Math.max(lastScoredWeek, week);
    }
    // Weeks with stats objects but no games actually played shouldn't count.
    // (gp is the ground truth for "this week happened".)
    let maxPlayedWeek = 0;
    for (const { week, stats } of statWeeks) {
      for (const pid in stats) {
        const e = stats[pid];
        if (e && typeof e.gp === 'number' && e.gp >= 1) { maxPlayedWeek = Math.max(maxPlayedWeek, week); break; }
      }
    }
    lastScoredWeek = maxPlayedWeek || lastScoredWeek;
    // v5.0: never count a week whose games are still being played. Only
    // applies to an unfinished season; a complete one is trusted as-is.
    let partialWeek = null;
    if (league.status !== 'complete') {
      const fin = lastFinalWeek(season, opts.now);
      if (lastScoredWeek > fin) { partialWeek = lastScoredWeek; lastScoredWeek = fin; }
    }

    // --- the scoring window ----------------------------------------------
    const playoffWeekStart = settings.playoff_week_start || 15;
    const titleWeek = championshipWeek(bracket, playoffWeekStart, settings.playoff_round_type, settings);
    const seasonComplete = league.status === 'complete' || lastScoredWeek >= titleWeek;
    // Never score past the league's own title game, and never past the last
    // week actually played.
    const maxWeek = Math.max(1, Math.min(titleWeek, lastScoredWeek || titleWeek));

    // A season with nothing in it. The caller renders an explanation rather
    // than a page of zeroes.
    const noGamesPlayed = lastScoredWeek === 0;

    // --- ownership -------------------------------------------------------
    const currentRosterPlayers = {};
    for (const r of rosters || []) {
      currentRosterPlayers[r.roster_id] = r.players || [];
    }
    const ownership = buildOwnership(transactions, currentRosterPlayers, maxWeek);

    // --- trades ----------------------------------------------------------
    const rawTrades = transactions
      .filter((t) => t.type === 'trade' && t.status === 'complete')
      .sort((a, b) => a.created - b.created);

    const { trades: uniqueTrades, dropped: duplicateTradeIds } = dedupeTrades(rawTrades);

    const trades = uniqueTrades
      .sort((a, b) => a.created - b.created)
      .map((t) => {
        const drops = t.drops || {};
        const assets = Object.keys(t.adds || {}).map((pid) => ({
          pid,
          to: t.adds[pid],
          from: drops[pid] !== undefined ? drops[pid] : null,
        }));
        // Players released to free agency inside a trade (rare): shown, not scored.
        const released = Object.keys(drops)
          .filter((pid) => !(t.adds && pid in t.adds))
          .map((pid) => ({ pid, from: drops[pid] }));
        return {
          id: t.id, week: t.week, leg: t.leg, created: t.created,
          assets, released,
          faab: (t.faab || []).map((f) => ({ sender: f.sender, receiver: f.receiver, amount: f.amount })),
          picks: (t.picks || []).map((p) => ({
            season: p.season, round: p.round,
            original: p.roster_id, from: p.previous_owner_id, to: p.owner_id,
          })),
        };
      });

    // --- identity --------------------------------------------------------
    const userById = {};
    for (const u of users || []) {
      userById[u.user_id] = {
        displayName: u.display_name || 'unknown',
        teamName: ((u.metadata && u.metadata.team_name) || '').trim() || null,
      };
    }
    const rosterOwner = {};
    for (const r of rosters || []) rosterOwner[r.roster_id] = r.owner_id;

    // Sleeper's own bottom line per roster (regular-season W/L/T) — used to
    // validate the matchup-derived records, and for the (W-L) display.
    const rosterRecords = {};
    for (const r of rosters || []) {
      const s = r.settings || {};
      rosterRecords[r.roster_id] = {
        wins: s.wins || 0, losses: s.losses || 0, ties: s.ties || 0,
      };
    }

    // Champion of THIS season. v5.5: read it off the title game first.
    // metadata.latest_league_winner_roster_id is carried over from LAST
    // season until Sleeper marks this one complete (Cam's 2026 still shows
    // the 2025 champ), so between the title game going final and the status
    // flip it crowned the wrong team. Metadata is only trusted once the
    // season is complete. Scoring still gates on seasonComplete.
    const titleGame = Array.isArray(bracket)
      ? bracket.find((m) => m && m.p === 1 && typeof m.w === 'number') : null;
    const metaChamp = (league.status === 'complete' && league.metadata &&
      league.metadata.latest_league_winner_roster_id)
      ? Number(league.metadata.latest_league_winner_roster_id) : null;
    const championRosterId = titleGame ? titleGame.w : metaChamp;

    // Last week each roster was still alive in the winners bracket. Drives
    // the "did this trade matter in the playoffs" narrative; deliberately NOT
    // used to gate scoring, which would break the zero-sum invariant.
    // v5.6: championship-path games only. Sleeper's winners bracket also
    // holds placement games (3rd, 5th place); a team in the 5th-place game
    // was knocked out the week before, and its week 16 was being written up
    // as "during the playoffs — the weeks that decide things".
    const bracketAlive = {};
    const nRounds = bracketRounds(bracket);
    if (Array.isArray(bracket)) {
      for (const m of bracket) {
        if (m && typeof m.p === 'number' && m.p !== 1) continue;
        const wks = roundWeeks(playoffWeekStart, settings.playoff_round_type, (m && m.r) || 1, nRounds);
        const wk = wks[wks.length - 1];
        for (const key of ['t1', 't2']) {
          const rid = m && m[key];
          if (typeof rid === 'number') bracketAlive[rid] = Math.max(bracketAlive[rid] || 0, wk);
        }
      }
    }

    // The winners bracket itself, normalized. scoring.js keeps counting
    // wins and losses through it so the scoreboard's records don't freeze at
    // the end of the regular season and the champion finishes first.
    //   p  — placement game (1 = title, 3 = third place, 5 = fifth…);
    //        absent means a game on the championship path.
    //   w/l — winner and loser, present once Sleeper has decided the game.
    const winnersBracket = Array.isArray(bracket)
      ? bracket
        .filter((m) => m && typeof m.r === 'number')
        .map((m) => ({
          round: m.r,
          match: m.m,
          placement: typeof m.p === 'number' ? m.p : null,
          t1: typeof m.t1 === 'number' ? m.t1 : null,
          t2: typeof m.t2 === 'number' ? m.t2 : null,
          winner: typeof m.w === 'number' ? m.w : null,
          loser: typeof m.l === 'number' ? m.l : null,
          weeks: roundWeeks(playoffWeekStart, settings.playoff_round_type, m.r, nRounds),
        }))
      : [];

    const playerNames = {};
    for (const pid in pos) playerNames[pid] = (players[pid] && players[pid].name) || pid;

    const dataset = {
      meta: {
        leagueId: targetId,
        pastedLeagueId: leagueId,
        name: league.name,
        season,
        status: league.status,
        rosterPositions: league.roster_positions || [],
        numTeams: league.total_rosters || (rosters || []).length,
        playoffWeekStart,
        championshipWeek: titleWeek,
        playoffTeams: settings.playoff_teams || null,
        playoffRoundType: settings.playoff_round_type || 0,
        playoffRounds: nRounds,
        tradeDeadline: settings.trade_deadline || null,
        // 0 = redraft, 1 = keeper, 2 = dynasty. Drives copy, not math —
        // the draft-derived pick curve encodes format on its own.
        leagueType: typeof settings.type === 'number' ? settings.type : 0,
        waiverBudget: typeof settings.waiver_budget === 'number' ? settings.waiver_budget : 100,
        seasonComplete,
        noGamesPlayed,
        lastScoredWeek,
        maxWeek,
        partialWeek,
        championRosterId,
        duplicateTradeIds,
      },
      seasonChain: chain,
      userById, rosterOwner, rosterRecords, bracketAlive, winnersBracket,
      matchups: matchupWeeks,
      draft: draftMeta, draftPicks,
      pts, played, pos, ownership, trades, playerNames,
    };

    _datasetCache.set(targetId, dataset);
    onProgress({ stage: 'done', detail: 'Crunching the verdicts…' });
    return dataset;
  }

  function range(a, b) {
    const out = [];
    for (let i = a; i <= b; i++) out.push(i);
    return out;
  }

  const api = {
    loadLeague, loadSeasonChain, defaultSeason, findNewerSeasons, findUserLeagues, newestSeason, identifyId,
    buildOwnership, dedupeTrades, championshipWeek, bracketRounds, roundWeeks, pointsFor,
    effectiveWeek, kickoffThursday, lastFinalWeek, estTitleWeek, seasonOver,
    SKILL, LAST_WEEK, getJSON, fetchWeekCap,
  };
  global.SleeperFetch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
