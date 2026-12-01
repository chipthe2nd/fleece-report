/* =========================================================================
 * render.js — DOM rendering only. Math lives in scoring.js, words in
 * copy.js, data in fetch.js.
 *
 * All user-controlled strings (usernames, league names, player names) go
 * through textContent — never innerHTML — so a league named
 * "<script>" stays a league name.
 *
 * v4 changes:
 *   - OPAQUE GRADING. The 1-to-5 component scores are gone from the card, as
 *     are raw points-over-replacement figures. A side shows a letter, a
 *     verdict word, and evidence. The methodology expander is where anyone
 *     who wants the machinery can find it.
 *   - BOTH LEDGERS. Every side lists what came back AND what went out the
 *     door. Without the second column a low grade next to a productive haul
 *     reads as a broken grader — which is exactly what happened when the
 *     first opaque cards were reviewed.
 *   - THE SCOREBOARD RANKS BY RECORD. Standings order, points-for as the
 *     tiebreak, with trade value accruing alongside as a bar. That contrast —
 *     who traded well against who actually won — is the point of the panel.
 *   - ONE REPLAY, NOT TWO. The static season-ledger table duplicated the
 *     timelapse; the interactive one survives and the State of the League
 *     section keeps only its narrative.
 *   - SCRUBBING. Play/pause plus a week slider, so any week can be inspected.
 *   - Sides can be UNGRADED (held too briefly to judge); nothing here may
 *     assume a letter exists.
 * ========================================================================= */
(function (global) {
  'use strict';

  const NAME_MODE = 'manager';

  function makeNames(dataset) {
    const manager = (rosterId) => {
      const uid = dataset.rosterOwner[rosterId];
      const u = dataset.userById[uid] || {};
      const mgr = u.displayName || `Roster ${rosterId}`;
      const team = u.teamName || mgr;
      if (NAME_MODE === 'team') return team;
      if (NAME_MODE === 'both') return `${mgr} (${team})`;
      return mgr;
    };
    const player = (pid) => dataset.playerNames[pid] || `Player #${pid}`;
    return { manager, player };
  }

  // ------------------------------------------------------------- helpers

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  const r0 = (x) => Math.round(x).toLocaleString();

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  const LIGHT_CLASS = { 1: 'light-green', 0: 'light-yellow', '-1': 'light-red' };
  const LIGHT_WORD = { 1: 'Good', 0: 'Fine', '-1': 'Bad' };

  function lightDot(value, label, naTitle) {
    const wrap = el('span', 'light');
    const dot = el('span', 'light-dot ' + (value === null || value === undefined ? 'light-na' : LIGHT_CLASS[value]));
    dot.setAttribute('aria-hidden', 'true');
    if (value === null || value === undefined) dot.textContent = '–';
    wrap.appendChild(dot);
    const sr = el('span', 'sr-only',
      `${label}: ${value === null || value === undefined ? (naTitle || 'not applicable') : LIGHT_WORD[value]}`);
    wrap.appendChild(sr);
    if (value === null || value === undefined) wrap.title = naTitle || 'Not applicable';
    return wrap;
  }

  function ratingRow(label, value, naText) {
    const row = el('div', 'rating-row');
    row.appendChild(lightDot(value, label, naText));
    row.appendChild(el('span', 'rating-label', label));
    if ((value === null || value === undefined) && naText) {
      row.appendChild(el('span', 'rating-na', naText));
    }
    return row;
  }

  function fleeceStickerEl(role, sticker) {
    const s = el('span', 'sticker sticker-' + role);
    const g = el('span', 'sticker-glyph', sticker.glyph);
    g.setAttribute('aria-hidden', 'true');
    s.appendChild(g);
    s.appendChild(el('span', 'sr-only', sticker.label));
    s.title = sticker.title;
    return s;
  }

  /** Grade CSS class. Tolerates a null grade (a side held too briefly). */
  const gradeClass = (g) =>
    !g ? 'grade-none'
      : 'grade-' + g[0].toLowerCase() + (/\+/.test(g) ? 'p' : '');

  function recordText(rec) {
    if (!rec) return null;
    const base = `${rec.wins}-${rec.losses}`;
    return `(${rec.ties ? base + '-' + rec.ties : base})`;
  }

  function appendManagerMeta(parent, rosterId, analysis) {
    const rec = analysis.records && analysis.records[rosterId];
    const rt = recordText(rec);
    if (rt) parent.appendChild(el('span', 'mgr-record mono', rt));
    if (analysis.champion === rosterId) {
      const crown = el('span', 'mgr-crown', '👑');
      crown.setAttribute('aria-hidden', 'true');
      crown.title = global.SleeperCopy.STRINGS.championTitle;
      parent.appendChild(crown);
      parent.appendChild(el('span', 'sr-only', global.SleeperCopy.STRINGS.championTitle));
    }
  }

  // -------------------------------------------------------------- screens

  function renderLoading(root, progress) {
    root.replaceChildren();
    const box = el('section', 'panel loading-panel');
    box.setAttribute('aria-live', 'polite');
    box.appendChild(el('div', 'loading-kicker', 'Opening the ledger'));
    const detail = el('div', 'loading-detail', progress.detail || 'Working…');
    detail.id = 'loading-detail';
    box.appendChild(detail);
    const barWrap = el('div', 'loading-bar-wrap');
    const bar = el('div', 'loading-bar');
    bar.id = 'loading-bar';
    barWrap.appendChild(bar);
    box.appendChild(barWrap);
    const blurb = el('div', 'loading-blurb', '');
    blurb.id = 'loading-blurb';
    box.appendChild(blurb);
    root.appendChild(box);
  }

  function updateLoading(progress, blurb) {
    const d = document.getElementById('loading-detail');
    if (d && progress.detail) d.textContent = progress.detail;
    const bar = document.getElementById('loading-bar');
    if (bar) {
      const stageBase = {
        chain: 2, league: 4, core: 6, players: 8, transactions: 10,
        matchups: 40, stats: 50, compute: 88, done: 96,
      };
      let pct = stageBase[progress.stage] || 5;
      if (progress.total) {
        const span = progress.stage === 'transactions' ? 30 : progress.stage === 'matchups' ? 10 : 35;
        pct = (stageBase[progress.stage] || 10) + (progress.done / progress.total) * span;
      }
      bar.style.width = Math.min(98, pct) + '%';
    }
    const b = document.getElementById('loading-blurb');
    if (b && blurb) b.textContent = blurb;
  }

  function renderError(root, message) {
    root.replaceChildren();
    const box = el('section', 'panel error-panel');
    box.setAttribute('role', 'alert');
    box.appendChild(el('div', 'error-kicker', 'Objection'));
    box.appendChild(el('p', 'error-text', message));
    root.appendChild(box);
  }

  /**
   * v5.2: first-visit panel — what this is, how to get in, how long it
   * takes. Replaced by the loading screen as soon as anything runs.
   */
  function renderWelcome(root) {
    const C2 = global.SleeperCopy.STRINGS;
    root.replaceChildren();
    const box = el('section', 'panel welcome-panel');
    box.appendChild(el('div', 'welcome-kicker', C2.welcomeKicker));
    const ol = el('ol', 'welcome-steps');
    C2.welcomeSteps.forEach(([title, body], i) => {
      const li = el('li', 'welcome-step');
      li.appendChild(el('span', 'welcome-num mono', String(i + 1).padStart(2, '0')));
      const txt = el('div', 'welcome-txt');
      txt.appendChild(el('strong', 'welcome-title', title));
      txt.appendChild(el('span', 'welcome-body', body));
      li.appendChild(txt);
      ol.appendChild(li);
    });
    box.appendChild(ol);
    const det = el('details', 'welcome-find');
    det.appendChild(el('summary', 'welcome-find-title', C2.findTitle));
    const dl = el('dl', 'welcome-find-list');
    for (const [term, desc] of C2.findSteps) {
      dl.appendChild(el('dt', null, term));
      dl.appendChild(el('dd', null, desc));
    }
    det.appendChild(dl);
    box.appendChild(det);
    root.appendChild(box);
  }

  /**
   * v5.1: a username matched several leagues. One button per league; the
   * caller decides what a pick does.
   */
  function renderLeaguePicker(root, found, onPick, focusLeagueId) {
    const C2 = global.SleeperCopy.STRINGS;
    root.replaceChildren();
    const box = el('section', 'panel pick-panel');
    box.appendChild(el('div', 'pick-kicker', C2.pickKicker));
    box.appendChild(el('h2', 'pick-title', C2.pickTitle(found.username)));
    box.appendChild(el('p', 'pick-note', C2.pickNote(found.leagues.length, found.season)));
    const list = el('div', 'pick-list');
    for (const l of found.leagues) {
      const b = el('button', 'pick-opt');
      b.type = 'button';
      b.appendChild(el('span', 'pick-name', l.name));
      b.appendChild(el('span', 'pick-meta mono', C2.pickMeta(l)));
      b.addEventListener('click', () => onPick(l));
      list.appendChild(b);
    }
    box.appendChild(list);
    root.appendChild(box);
    // Coming back from a report: land on the league they just looked at.
    const back = focusLeagueId && [...list.querySelectorAll('button')]
      .find((b, i) => found.leagues[i] && found.leagues[i].leagueId === focusLeagueId);
    const first = back || list.querySelector('button');
    if (first) first.focus({ preventScroll: true });
  }

  /**
   * v5.6: a "back to your leagues" link at the top of whatever is showing
   * (report, empty season or error), for reports opened from a username's
   * league list. Without it the only way back was retyping the username.
   */
  function renderBackLink(root, label, onBack) {
    const b = el('button', 'back-link', label);
    b.type = 'button';
    b.addEventListener('click', onBack);
    root.prepend(b);
    return b;
  }

  /**
   * A season with nothing in it. v3 rendered this as a page of zeroes, which
   * is how two testers concluded the app was broken.
   */
  function renderEmptySeason(root, dataset, analysis, onPickSeason) {
    const C2 = global.SleeperCopy.STRINGS;
    const box = el('section', 'panel empty-panel');
    box.appendChild(el('div', 'stamp stamp-empty', 'NOTHING TO GRADE'));
    box.appendChild(el('p', 'empty-text',
      analysis.emptyReason === 'no-games'
        ? C2.emptyNoGames(dataset.meta.season)
        : C2.emptyTooEarly(dataset.meta.lastScoredWeek)));
    const picker = seasonPicker(dataset, onPickSeason);
    if (picker) box.appendChild(picker);
    root.appendChild(box);
  }

  /**
   * Season chooser. Built from the previous_league_id chain so a league whose
   * current season hasn't kicked off can still be graded on last year.
   */
  function seasonPicker(dataset, onPickSeason) {
    const C2 = global.SleeperCopy.STRINGS;
    const chain = dataset.seasonChain || [];
    if (chain.length < 2 || typeof onPickSeason !== 'function') return null;
    const wrap = el('div', 'season-picker');
    wrap.appendChild(el('span', 'season-label', C2.seasonLabel));
    const list = el('div', 'season-options');
    let anyLive = false;
    for (const c of chain) {
      const active = c.leagueId === dataset.meta.leagueId;
      // v5.5: once the title game is final the season is over, whatever
      // Sleeper's status still says (it can sit on post_season for days).
      const over = c.complete || c.over || (active && dataset.meta.seasonComplete);
      if (!over && c.live && c.finalWeeks >= 1) anyLive = true;
      const b = el('button', 'season-opt' + (active ? ' season-opt-active' : ''));
      b.type = 'button';
      b.textContent = over ? c.season
        : c.live && c.finalWeeks >= 1 ? C2.seasonLive(c.season, Math.min(c.finalWeeks, 18))
          : c.isCurrentSeason ? C2.seasonNotPlayed(c.season)
            : C2.seasonInProgress(c.season);
      b.disabled = c.leagueId === dataset.meta.leagueId;
      b.addEventListener('click', () => onPickSeason(c.leagueId));
      list.appendChild(b);
    }
    wrap.appendChild(list);
    if (anyLive) wrap.appendChild(el('div', 'season-hint', C2.seasonHint));
    return wrap;
  }

  // --------------------------------------------------------- results page

  function renderResults(root, dataset, analysis, onPickSeason) {
    const names = makeNames(dataset);
    const C = global.SleeperCopy;
    if (C.setSeasonState) C.setSeasonState(dataset.meta);
    root.replaceChildren();

    // ---- league masthead ----
    const head = el('header', 'league-head');
    head.appendChild(el('div', 'league-kicker', `The ${dataset.meta.season} Ledger`));
    head.appendChild(el('h2', 'league-name', dataset.meta.name));
    const sub = el('div', 'league-sub');
    sub.appendChild(el('span', null, `${dataset.meta.numTeams} teams`));
    sub.appendChild(el('span', 'dot-sep', '·'));
    sub.appendChild(el('span', null,
      `${analysis.trades.length} trade${analysis.trades.length === 1 ? '' : 's'}`));
    sub.appendChild(el('span', 'dot-sep', '·'));
    sub.appendChild(el('span', null,
      `graded through week ${dataset.meta.maxWeek}`));
    head.appendChild(sub);
    if (!dataset.meta.seasonComplete) {
      head.appendChild(el('div', 'in-progress-note',
        C.STRINGS.inProgress(dataset.meta.maxWeek, dataset.meta.partialWeek)));
    }
    const picker = seasonPicker(dataset, onPickSeason);
    if (picker) head.appendChild(picker);
    root.appendChild(head);

    if (analysis.empty) {
      renderEmptySeason(root, dataset, analysis, onPickSeason);
      return;
    }

    // ---- zero trades ----
    if (!analysis.trades.length) {
      const empty = el('section', 'panel empty-panel');
      empty.appendChild(el('div', 'stamp stamp-empty', 'NO TRADES FILED'));
      empty.appendChild(el('p', 'empty-text',
        C.zeroTradesLine(dataset.meta.numTeams, dataset.meta.leagueId)));
      root.appendChild(empty);
      return;
    }

    // ---- the scoreboard (the only replay; the static table is gone) ----
    root.appendChild(renderScoreboard(dataset, analysis, names));

    // ---- state of the league: narrative only now ----
    root.appendChild(renderSeasonNotes(dataset, analysis, names));

    // ---- trade cards ----
    const cardsWrap = el('section', 'cards');
    const cardsHead = el('div', 'section-head');
    cardsHead.appendChild(el('h3', 'section-title', 'The Trades'));
    cardsHead.appendChild(el('p', 'section-note', C.STRINGS.ratingsExplainer));
    cardsWrap.appendChild(cardsHead);
    for (const t of analysis.trades) {
      cardsWrap.appendChild(renderTradeCard(t, analysis, dataset, names));
    }
    root.appendChild(cardsWrap);

    root.appendChild(renderMethodology(analysis));
  }

  // ---- the scoreboard: standings order, trade value alongside ----

  function renderScoreboard(dataset, analysis, names) {
    const C = global.SleeperCopy;
    const C2 = C.STRINGS;
    const T = analysis.timeline;
    const sec = el('section', 'panel timelapse');

    sec.appendChild(el('div', 'ledger-kicker', C2.timelapseKicker));
    const titleRow = el('div', 'timelapse-title-row');
    titleRow.appendChild(el('h3', 'ledger-title', C2.timelapseTitle));
    sec.appendChild(titleRow);

    // Rows are ordered by RECORD, so if the matchup-derived records failed
    // validation we cannot simply hide them the way v3 did — they are the
    // sort key. Fall back to Sleeper's own final records, frozen.
    const useWeekly = T.recordsValid;
    if (!useWeekly && global.console && console.warn) {
      console.warn('Scoreboard: computed weekly records did not match Sleeper — falling back to final records.', T.recordMismatches);
    }

    const bar = el('div', 'timelapse-bar');
    const weekLabel = el('div', 'timelapse-week mono', C2.timelapseWeek(0));
    bar.appendChild(weekLabel);

    const controls = el('div', 'timelapse-controls');
    const playBtn = el('button', 'timelapse-btn', C2.timelapsePause);
    playBtn.type = 'button';
    const replayBtn = el('button', 'timelapse-btn', C2.timelapseReplay);
    replayBtn.type = 'button';
    const skipBtn = el('button', 'timelapse-btn', C2.timelapseSkip);
    skipBtn.type = 'button';
    controls.appendChild(playBtn);
    controls.appendChild(replayBtn);
    controls.appendChild(skipBtn);
    bar.appendChild(controls);
    sec.appendChild(bar);

    // The scrubber — drag to any week, which is what the founder asked for
    // and what makes a single interesting week inspectable.
    const scrub = el('input', 'timelapse-scrub');
    scrub.type = 'range';
    scrub.min = '0';
    scrub.max = String(T.maxWeek);
    scrub.step = '1';
    scrub.value = '0';
    scrub.setAttribute('aria-label', C2.timelapseScrub);
    sec.appendChild(scrub);

    // Narrow screens put the trade-value bar on its own slim row (see the
    // 700px breakpoint in styles.css), so each row needs a little more room.
    const narrow = typeof window !== 'undefined' && window.matchMedia
      && window.matchMedia('(max-width: 700px)').matches;
    const ROW_H = narrow ? 52 : 42;
    const rids = T.rosterIds.slice();
    const maxAbs = Math.max(1, ...rids.map((rid) =>
      Math.max(...T.cumNet[rid].map(Math.abs), 0)));

    // Fleece stickers ride on the scoreboard rows now that the static ledger
    // table is gone. Each one is pinned to the week of its trade and stays
    // hidden until the replay reaches it — the season starts with nobody
    // wearing shears or wool.
    const stickersByRoster = {};
    for (const row of analysis.leaderboard) {
      stickersByRoster[row.rosterId] = { committed: row.fleecings || [], suffered: row.fleecedIn || [] };
    }
    const timedStickers = [];   // [{el, week}]

    const rowsWrap = el('div', 'timelapse-rows');
    rowsWrap.style.height = (rids.length * ROW_H) + 'px';
    const rowEls = {};
    let anyFleece = false;
    for (const rid of rids) {
      const row = el('div', 'timelapse-row');
      row.style.height = ROW_H + 'px';
      const rank = el('span', 'timelapse-rank mono', '');
      const name = el('span', 'timelapse-name', names.manager(rid));
      const rec = el('span', 'timelapse-record mono', '');
      if (analysis.champion === rid) {
        const crown = el('span', 'mgr-crown', '👑');
        crown.setAttribute('aria-hidden', 'true');
        crown.title = C2.championTitle;
        name.appendChild(crown);
      }
      const marks = stickersByRoster[rid];
      if (marks && (marks.committed.length || marks.suffered.length)) {
        anyFleece = true;
        const strip = el('span', 'fleece-stickers');
        const addTimed = (role, entry) => {
          const st = fleeceStickerEl(role, C.fleeceSticker(role, entry, names));
          st.hidden = true;
          strip.appendChild(st);
          timedStickers.push({ el: st, week: entry.week || 1 });
        };
        for (const entry of marks.committed) addTimed('fleecer', entry);
        for (const entry of marks.suffered) addTimed('fleeced', entry);
        name.appendChild(strip);
      }
      const barWrap = el('span', 'timelapse-bar-wrap');
      const barEl = el('span', 'ledger-bar bar-pos');
      barWrap.appendChild(barEl);
      row.appendChild(rank);
      row.appendChild(name);
      row.appendChild(rec);
      row.appendChild(barWrap);
      rowsWrap.appendChild(row);
      rowEls[rid] = { row, rank, rec, bar: barEl };
    }
    sec.appendChild(rowsWrap);
    sec.appendChild(el('div', 'ledger-unit', C2.timelapseUnit));
    if (anyFleece) sec.appendChild(el('div', 'ledger-legend', C2.fleeceLegend));

    function recordAt(rid, week) {
      if (week === 0) return { w: 0, l: 0, t: 0 };
      if (!useWeekly) {
        // Frozen fallback: the full-season record (regular season plus the
        // winners bracket) from the first week on.
        const f = (T.finalRecords && T.finalRecords[rid]) || analysis.records[rid] || { wins: 0, losses: 0, ties: 0 };
        return { w: f.wins, l: f.losses, t: f.ties };
      }
      return T.recordsByWeek[rid][week - 1];
    }

    function tierAt(rid, week) {
      if (week === 0 || !T.bracketTierByWeek) return 0;
      const arr = T.bracketTierByWeek[rid] || [];
      // In the frozen fallback, use the final bracket standing throughout the
      // playoff weeks so the champion still ends up on top.
      const idx = useWeekly ? week - 1 : arr.length - 1;
      return week >= T.playoffStart ? (arr[idx] || 0) : 0;
    }

    function stateAt(week) {
      return rids.map((rid) => ({
        rid,
        net: week === 0 ? 0 : T.cumNet[rid][week - 1],
        rec: recordAt(rid, week),
        tier: tierAt(rid, week),
        pf: T.pointsFor[rid] || 0,
      })).sort((a, b) => {
        // Standings order: playoff standing once the bracket starts (so the
        // champion finishes first), then wins, fewer losses, points-for.
        // Trade value never sorts this list — the whole point of the panel
        // is to watch trade value move independently of the standings.
        const aw = a.rec.w + 0.5 * a.rec.t;
        const bw = b.rec.w + 0.5 * b.rec.t;
        return (b.tier - a.tier) || (bw - aw) || (a.rec.l - b.rec.l) || (b.pf - a.pf) || (a.rid - b.rid);
      });
    }

    function update(week) {
      weekLabel.textContent = week >= T.playoffStart && week <= T.maxWeek
        ? C2.timelapsePlayoffWeek(week) : C2.timelapseWeek(week);
      if (scrub.value !== String(week)) scrub.value = String(week);
      // Badges appear in the week their trade went through, and vanish again
      // if the scrubber is dragged back before it.
      for (const ts of timedStickers) {
        const show = week >= ts.week;
        if (ts.el.hidden === show) {
          ts.el.hidden = !show;
          if (show) ts.el.classList.add('sticker-pop');
          else ts.el.classList.remove('sticker-pop');
        }
      }
      const order = stateAt(week);
      order.forEach((s, i) => {
        const r = rowEls[s.rid];
        r.row.style.transform = `translateY(${i * ROW_H}px)`;
        r.rank.textContent = String(i + 1).padStart(2, '0');
        // Diverging from the centre line. With the numeric value gone from
        // the card, this bar is the only trade-value signal on the page, and
        // a left-anchored bar distinguishes +50 from -50 by colour alone —
        // which is no distinction at all for a colourblind reader.
        const pct = Math.min(50, (Math.abs(s.net) / maxAbs) * 50);
        r.bar.className = 'ledger-bar ' + (s.net >= 0 ? 'bar-pos' : 'bar-neg');
        r.bar.style.width = Math.max(0.6, pct) + '%';
        r.bar.style.left = s.net >= 0 ? '50%' : (50 - pct) + '%';
        r.bar.title = (s.net >= 0 ? 'gained ' : 'lost ') + r0(Math.abs(s.net)) + ' in trade value';
        r.rec.textContent = `${s.rec.w}-${s.rec.l}${s.rec.t ? '-' + s.rec.t : ''}`;
      });
    }

    // One week per beat. v4.0 used 650ms, which turned a 17-week season
    // into an eleven-second blur; this is slow enough to read a row move.
    const WEEK_MS = 1500;
    let timer = null;
    let week = 0;
    function stop() {
      if (timer) { clearInterval(timer); timer = null; }
      playBtn.textContent = C2.timelapsePlay;
    }
    function start() {
      if (timer) return;
      playBtn.textContent = C2.timelapsePause;
      timer = setInterval(() => {
        // The report was replaced (new league, new season): don't keep
        // ticking a detached scoreboard forever.
        if (!sec.isConnected) { stop(); return; }
        week++;
        update(week);
        if (week >= T.maxWeek) stop();
      }, WEEK_MS);
    }
    function replay() { stop(); week = 0; update(0); start(); }
    function skip() { stop(); week = T.maxWeek; update(week); }

    playBtn.addEventListener('click', () => {
      if (timer) stop();
      else {
        if (week >= T.maxWeek) week = 0;
        update(week);
        start();
      }
    });
    replayBtn.addEventListener('click', replay);
    skipBtn.addEventListener('click', skip);
    // Scrubbing always takes over from playback — dragging is an explicit
    // request to look at one week.
    scrub.addEventListener('input', () => {
      stop();
      week = Number(scrub.value);
      update(week);
    });

    if (prefersReducedMotion()) {
      rowsWrap.classList.add('no-motion');
      skip();
    } else {
      update(0);
      setTimeout(() => {
        if (!sec.isConnected) { stop(); return; }
        start();
      }, 400);
    }

    return sec;
  }

  // ---- state of the league: narrative only ----

  function renderSeasonNotes(dataset, analysis, names) {
    const C = global.SleeperCopy;
    const sec = el('section', 'panel ledger');
    sec.appendChild(el('div', 'ledger-kicker', 'State of the League'));
    sec.appendChild(el('h3', 'ledger-title', 'Season Trade Ledger'));
    const season = C.seasonCopy(analysis, names);
    if (season.intro) sec.appendChild(el('p', 'ledger-intro', season.intro));
    if (season.notes.length) {
      const notes = el('div', 'ledger-notes');
      for (const n of season.notes) notes.appendChild(el('p', 'ledger-note', n));
      sec.appendChild(notes);
    }
    return sec;
  }

  // ---- one trade card ----

  function renderTradeCard(t, analysis, dataset, names) {
    const C = global.SleeperCopy;
    const C2 = C.STRINGS;
    const card = el('article', 'panel trade-card' + (t.roundTrip ? ' trade-card-roundtrip' : ''));
    // Every card is a link target, so a single trade can be sent around.
    card.id = tradeAnchor(t.index);

    const head = el('header', 'trade-head');
    const left = el('div', 'trade-head-left');
    left.appendChild(el('div', 'trade-no', `Trade No. ${t.index}`));
    const meta = el('div', 'trade-meta');
    // A trade processed after a week's games counts from the following
    // week; say so, because the reader remembers the week it was made in.
    const shifted = typeof t.leg === 'number' && t.leg !== t.week;
    meta.appendChild(el('span', null, shifted ? formatDate(t.created) : `Week ${t.week}`));
    meta.appendChild(el('span', 'dot-sep', '·'));
    meta.appendChild(el('span', shifted ? 'trade-meta-shift' : null,
      shifted ? C2.countsFromWeek(t.week) : formatDate(t.created)));
    meta.appendChild(el('span', 'dot-sep', '·'));
    meta.appendChild(el('span', null,
      `${t.nTeams} teams, ${t.nAssets} piece${t.nAssets === 1 ? '' : 's'}`));
    if (t.roundTrip) {
      meta.appendChild(el('span', 'dot-sep', '·'));
      meta.appendChild(el('span', 'trade-meta-undone', C2.roundTripMeta(t.roundTrip.days)));
    }
    left.appendChild(meta);
    head.appendChild(left);
    head.appendChild(shareButton(t, dataset, names));
    card.appendChild(head);

    if (t.roundTrip) {
      const stamp = el('div', 'stamp stamp-roundtrip', C2.roundTripStamp);
      stamp.setAttribute('aria-hidden', 'true');
      card.appendChild(stamp);
    }

    const m = analysis.meta;
    const sides = el('div', 'sides sides-' + Math.min(t.sides.length, 3));
    for (const s of t.sides) {
      // Why a side has no playoff verdict: the playoffs haven't happened,
      // the roster never made the bracket, or the haul was gone by then.
      const playoffNa = m.maxWeek < m.playoffWeekStart ? C2.playoffNaFuture
        : !s.inBracket ? C2.playoffNaMissed : C2.playoffNaHeld;
      sides.appendChild(renderSide(s, t, names, playoffNa, analysis));
    }
    card.appendChild(sides);

    const formLine = C.formNote(t.formSpotlight, names);
    if (formLine) card.appendChild(el('p', 'form-note', formLine));

    const extras = C.extrasList(t, names);
    if (extras.length) {
      const strip = el('div', 'extras-strip');
      strip.appendChild(el('div', 'extras-kicker', C2.extrasKicker));
      const items = el('ul', 'extras-items');
      for (const line of extras) items.appendChild(el('li', 'extras-item', line));
      strip.appendChild(items);
      card.appendChild(strip);
    }

    const verdict = el('div', 'verdict');
    verdict.appendChild(el('div', 'verdict-kicker', 'The Verdict'));
    verdict.appendChild(el('p', 'verdict-text', C.verdictFor(t, analysis.trades, names)));
    card.appendChild(verdict);

    return card;
  }

  function renderSide(s, t, names, playoffNa, analysis) {
    const C = global.SleeperCopy;
    const C2 = C.STRINGS;
    const side = el('div', 'side' + (s.fleece ? ' side-' + s.fleece : '') +
      (s.grade ? '' : ' side-ungraded'));

    // One uniform header for every side, in every column count:
    //   line 1  manager name · record · crown
    //   line 2  [grade box] [verdict word / stamp phrase / badge]  [FLEECED]
    // The FLEECED stamp lives on line 2, level with the grade, and wraps
    // under it when the column is narrow (three-team cards, phones).
    const top = el('div', 'side-top');
    const mgrLine = el('div', 'side-manager', names.manager(s.rosterId));
    appendManagerMeta(mgrLine, s.rosterId, analysis);
    top.appendChild(mgrLine);

    const row = el('div', 'side-grade-row');
    const g = el('div', 'side-grade ' + gradeClass(s.grade), s.grade || '—');
    g.setAttribute('aria-label', s.grade ? `Grade ${s.grade}` : 'Not graded');
    row.appendChild(g);

    // No component scores, no points-over-replacement — the letter and the
    // verdict word carry it, and the evidence below explains it. That is
    // the whole bargain of opaque grading.
    const gradeText = el('div', 'side-grade-text');
    gradeText.appendChild(el('div', 'side-verdict-word', C.verdictWord(s.grade)));
    if (s.fleece !== 'fleeced') {
      gradeText.appendChild(el('div', 'side-stamp',
        t.roundTrip ? C2.roundTripStamp
          : C.stampFor(s.grade, s === t.sides[0], t.id + s.rosterId, s.fleece)));
    }
    if (s.fleece) {
      const mark = el('div', 'side-sticker');
      mark.appendChild(fleeceStickerEl(s.fleece, C.fleeceCardSticker(s.fleece, t, names)));
      gradeText.appendChild(mark);
    }
    row.appendChild(gradeText);

    if (s.fleece === 'fleeced') {
      const stamp = el('div', 'stamp stamp-fleeced', C2.fleecedStamp);
      stamp.setAttribute('aria-hidden', 'true');
      row.appendChild(stamp);
    }
    top.appendChild(row);
    side.appendChild(top);

    // Why this letter. Never empty for a graded side.
    const un = C.ungradedNote(s, names, t);
    if (un) {
      side.appendChild(el('p', 'side-ungraded-note', un));
    } else {
      const ev = C.evidenceFor(s, t, names, analysis.meta);
      if (ev.length) {
        const list = el('ul', 'evidence-list');
        for (const e of ev) {
          list.appendChild(el('li', 'evidence-item evidence-' + e.tone, e.text));
        }
        side.appendChild(list);
      }
    }

    // ---- round trip: just who moved, no production ledgers ----
    if (t.roundTrip) {
      const moved = (t.sides.flatMap((o) => o.acquired).filter((d) => d.from === s.rosterId));
      const back = s.acquired;
      const line = (label, arr) => {
        const p = el('p', 'side-roundtrip-line');
        p.appendChild(el('span', 'ratings-kicker side-roundtrip-kicker', label));
        p.appendChild(document.createTextNode(arr.length
          ? arr.map((d) => `${names.player(d.pid)} (${d.pos || '?'})`).join(', ') : '—'));
        return p;
      };
      side.appendChild(line('Sent, then returned', moved));
      side.appendChild(line('Received, then returned', back));
      return side;
    }

    // ---- came back ----
    if (s.acquired.length) {
      const ratings = el('div', 'side-ratings');
      ratings.appendChild(el('div', 'ratings-kicker', C2.gotKicker));
      ratings.appendChild(ratingRow('Production', s.lights.production));
      ratings.appendChild(ratingRow('Availability', s.lights.availability));
      ratings.appendChild(ratingRow('Playoff production', s.lights.playoff,
        s.lights.playoff === null ? playoffNa : null));
      side.appendChild(ratings);

      const list = el('ul', 'player-list');
      let anyDisp = false;
      for (const d of s.acquired) {
        const li = el('li', 'player-row');
        const nameWrap = el('div', 'player-name-wrap');
        nameWrap.appendChild(el('span', 'player-name', names.player(d.pid)));
        nameWrap.appendChild(el('span', 'player-pos', d.pos || '?'));
        // What became of him. No tag means he was still on the roster at the
        // end — the common case, left silent so the tags that do appear read
        // as the exception they are.
        const disp = d.disposition;
        if (disp && (disp.kind === 'traded' || disp.kind === 'dropped')) {
          nameWrap.appendChild(el('span', 'player-disp player-disp-' + disp.kind,
            (disp.kind === 'traded' ? C2.dispFlipped : C2.dispCut) + ' ' + disp.week));
          anyDisp = true;
        }
        li.appendChild(nameWrap);
        const statWrap = el('div', 'player-stats');
        // Started points, not points over replacement. A reader can check
        // this against their own matchup history; POR they cannot.
        statWrap.appendChild(el('span', 'player-started mono',
          d.startedWeeks ? `${r0(d.startedPoints)} pts started` : 'never started'));
        statWrap.appendChild(el('span', 'player-weeks',
          `${d.startedWeeks}/${d.weeks} wk${d.missed ? ` · ${d.missed} missed` : ''}`));
        const dots = el('span', 'player-lights');
        dots.appendChild(lightDot(d.lights.production, 'Production'));
        dots.appendChild(lightDot(d.lights.availability, 'Availability'));
        dots.appendChild(lightDot(d.lights.playoff, 'Playoff production', playoffNa));
        statWrap.appendChild(dots);
        li.appendChild(statWrap);
        list.appendChild(li);
      }
      side.appendChild(list);
      if (anyDisp) side.appendChild(el('div', 'player-disp-legend', C2.dispLegend));
    } else {
      side.appendChild(el('div', 'side-gave-only', 'No players came back — picks or FAAB only.'));
    }

    // ---- out the door ----
    // Required under opaque grading. Without this column a low letter beside
    // a productive haul looks like a bug rather than a verdict.
    if (s.gaveUpDetail && s.gaveUpDetail.length) {
      const outWrap = el('div', 'side-gaveup');
      outWrap.appendChild(el('div', 'ratings-kicker', C2.gaveUpKicker));
      const list = el('ul', 'player-list player-list-out');
      for (const gv of s.gaveUpDetail) {
        const li = el('li', 'player-row');
        const nameWrap = el('div', 'player-name-wrap');
        nameWrap.appendChild(el('span', 'player-name', names.player(gv.pid)));
        nameWrap.appendChild(el('span', 'player-pos', gv.pos || '?'));
        li.appendChild(nameWrap);
        const statWrap = el('div', 'player-stats');
        statWrap.appendChild(el('span', 'player-started mono',
          `${r0(gv.total)} pts after`));
        statWrap.appendChild(el('span', 'player-weeks',
          gv.total > 0
            ? `${r0(gv.forReceiver)} for ${names.manager(gv.to)}`
            : `to ${names.manager(gv.to)}`));
        li.appendChild(statWrap);
        list.appendChild(li);
      }
      outWrap.appendChild(list);
      side.appendChild(outWrap);
    }

    return side;
  }

  function renderMethodology(analysis) {
    const C2 = global.SleeperCopy.STRINGS;
    const box = el('details', 'methodology');
    box.appendChild(el('summary', null, C2.methodologyTitle));
    const body = el('div', 'methodology-body');
    for (const p of C2.methodologyBody) body.appendChild(el('p', null, p));
    // The one place the machinery is visible, for the one person per league
    // who wants it.
    if (analysis.valuation) {
      const v = analysis.valuation;
      body.appendChild(el('p', 'methodology-fine',
        `In this league a full FAAB budget was priced at roughly ${r0(v.faabAnchor)} points of value, ` +
        `and draft picks were valued from ${v.pickCurveDerived ? 'this league’s own draft' : 'a pooled draft curve'}.`));
    }
    box.appendChild(body);
    return box;
  }

  // ------------------------------------------------------------- sharing

  const tradeAnchor = (index) => `trade-${index}`;

  /** The canonical URL for one trade card: league + season + #trade-N. */
  function tradeUrl(t, dataset) {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('league', dataset.meta.pastedLeagueId || dataset.meta.leagueId);
      url.searchParams.set('season', dataset.meta.season);
      url.hash = tradeAnchor(t.index);
      return url.toString();
    } catch (e) {
      return '#' + tradeAnchor(t.index);
    }
  }

  /** One-line summary for the share sheet: who got what letter. */
  function tradeSummary(t, dataset, names) {
    const C = global.SleeperCopy;
    const parts = t.sides.map((s) => `${names.manager(s.rosterId)}: ${s.grade ? `${s.grade} (${C.verdictWord(s.grade)})` : 'no verdict'}`);
    return `Trade No. ${t.index} · ${dataset.meta.name} ${dataset.meta.season} — ${parts.join(' · ')}`;
  }

  function shareButton(t, dataset, names) {
    const C2 = global.SleeperCopy.STRINGS;
    const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
    const btn = el('button', 'share-btn', canShare ? C2.shareBtn : C2.copyLinkBtn);
    btn.type = 'button';
    btn.title = C2.shareTitle;
    let resetTimer = null;
    const flash = (text) => {
      btn.textContent = text;
      btn.classList.add('share-btn-done');
      clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        btn.textContent = canShare ? C2.shareBtn : C2.copyLinkBtn;
        btn.classList.remove('share-btn-done');
      }, 2200);
    };
    btn.addEventListener('click', async () => {
      const url = tradeUrl(t, dataset);
      const text = tradeSummary(t, dataset, names);
      // Keep the address bar pointing at this card too, so a plain copy of
      // the URL from the browser also lands here.
      try { history.replaceState(null, '', url); } catch (e) { /* ignore */ }
      if (canShare) {
        try {
          await navigator.share({ title: `The Fleece Report — Trade No. ${t.index}`, text, url });
          return;
        } catch (e) {
          if (e && e.name === 'AbortError') return;   // user closed the sheet
        }
      }
      try {
        await navigator.clipboard.writeText(url);
        flash(C2.copiedBtn);
      } catch (e) {
        // Clipboard blocked (http://, old browser): fall back to a prompt the
        // user can copy from.
        try { window.prompt(C2.copyFallbackPrompt, url); } catch (e2) { /* ignore */ }
      }
    });
    return btn;
  }

  /**
   * Land on a deep-linked card: scroll it into view and light it up. Called
   * by app.js after render. Returns true if a card was found.
   */
  function revealLinkedTrade(root, hash) {
    const m = String(hash || '').match(/^#?(trade-\d+)$/);
    if (!m) return false;
    const card = root.querySelector('#' + m[1]);
    if (!card) return false;
    card.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    card.classList.add('trade-card-linked');
    setTimeout(() => card.classList.remove('trade-card-linked'), 4000);
    return true;
  }

  function formatDate(ms) {
    try {
      return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    } catch (e) {
      return '';
    }
  }

  const api = {
    renderResults, renderLoading, updateLoading, renderError, renderLeaguePicker, renderWelcome, renderBackLink,
    renderEmptySeason, seasonPicker, makeNames, NAME_MODE,
    revealLinkedTrade, tradeUrl, tradeAnchor,
  };
  global.SleeperRender = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
