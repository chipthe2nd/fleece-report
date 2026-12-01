/* =========================================================================
 * scoring.js — the grading engine.  [v4]
 *
 * Unchanged from the audited original:
 *   - Production counts points a player scored while owned. The net measures
 *     the ASSET, not lineup management.
 *   - Weeks a player did not play score 0 points-over-replacement, not a
 *     negative. Absence is surfaced through the Availability rating.
 *   - Trades are zero-sum: the receiver's gain is the sender's loss.
 *   - Replacement rank is DERIVED per league by simulating optimal lineups
 *     from roster_positions — never hardcoded.
 *   - The baseline is a band average around the replacement rank.
 *
 * v4 changes, all measured against live leagues before adoption:
 *
 *   1. PLAYOFF_WEIGHT 1.3 -> 1.2. Bracket-gated scoring was tested and
 *      rejected: zeroing playoff production for eliminated rosters broke the
 *      zero-sum invariant by up to 190 POR. Since the multiplier cannot know
 *      whether a team was alive, it should not inflate as hard.
 *      v5.7 (Chip, Nov 30 2026): 1.2 -> 1.15, still applied to every roster
 *      in playoff weeks, eliminated or not. Measured on 4 finished leagues:
 *      0 letters and 0 fleece flags change; nets move by at most 4.6 POR.
 *
 *   2. LINEAGE CHAIN on Trade Value. A player flipped three weeks later used
 *      to cost his original owner only three weeks of production. Now the
 *      value of an acquisition includes a share of whatever it was flipped
 *      for. Applied symmetrically, so zero-sum survives exactly (verified
 *      0.0000 across 41 trades in two leagues).
 *
 *   3. REALIZED VALUE replaces Lineup Impact. Only points scored while the
 *      player was actually IN THE STARTING LINEUP count. This is real data
 *      rather than v3's counterfactual roster — which assumed every given-up
 *      player was held all season, ignored waiver replacements, and could
 *      exceed legal roster size. Unlike Trade Value it is per-side, so both
 *      teams can win a trade.
 *
 *   4. EIGHT GRADE BANDS. No minus grades. Cutoffs hit all nine of the
 *      founder's anchor examples exactly.
 *
 *   5. PICKS AND FAAB carry value at last, feeding Trade Value only — you
 *      cannot start a draft pick. Both are zero-sum by construction.
 * ========================================================================= */
(function (global) {
  'use strict';

  const PLAYOFF_WEIGHT = 1.15;       // v5.7: 1.2 -> 1.15 (Chip, Nov 30). v3 used 1.3; see note 1 above
  const BAND = 6;                    // width of the rank band for the baseline
  const SKILL = ['QB', 'RB', 'WR', 'TE'];
  // Positions that get a replacement baseline. Kickers and defenses score
  // real fantasy points, and v4.0 let them into a trade at RAW points — no
  // baseline at all — which made a routine kicker swap grade as a heist.
  // They are baselined here but stay out of the lineup simulation, the FAAB
  // anchor and the pick curve, which are about skill positions.
  const BASE_POS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];

  const FLEECE_WIN = /^A/;
  const FLEECE_LOSS = /^[DF]/;

  const FORM_MIN_WEEKS = 2;
  // A form note needs a swing worth reading about. 2.2 -> 6.5 points a game
  // over a handful of starts is noise, not decision-time context.
  const FORM_MIN_SWING = 5.0;
  const FORM_MIN_GAMES_AFTER = 3;
  // ...and someone in the story has to have been a real scorer at some point.
  const FORM_MIN_PEAK = 8.0;

  // A side whose acquisitions were owned for fewer than this many weeks is
  // not graded at all. Live data is full of traded-and-traded-back pairs
  // where a letter would be computed off one week of noise.
  const MIN_WINDOW_WEEKS = 2;

  // Winning the asset exchange and never once starting the player is not a
  // "Solid" trade. When a side started none of its acquisitions across a
  // window this long or longer, the displayed grade is capped.
  const NEVER_STARTED_CAP_WEEKS = 3;
  const NEVER_STARTED_CAP = 'C';

  // Realized Value bucket width, as a fraction of the side's own average
  // positional baseline, per started week.
  const RV_BUCKET = 0.4;

  // How deep the lineage chain follows a flipped asset. Measured identical
  // at depths 1, 2, 3 and 5 on live leagues — real chains are short — so
  // this is a safety rail, not a tunable.
  const CHAIN_DEPTH = 3;

  // Unresolved future picks are worth half their slot-curve value. The
  // discount encodes both the founder's "players count for more" requirement
  // and the measured fact that draft slot explains only ~21% of the variance
  // in what a drafted player actually produces (R^2 = 0.215, n = 578).
  const PICK_DISCOUNT = 0.5;

  // Fallback draft-slot curve, fitted across four league-seasons. Used only
  // when a league's own draft is unreachable; otherwise the curve is derived
  // per league so that redraft, keeper and dynasty formats price themselves.
  const PICK_CURVE_FALLBACK = { A: 763.5, k: 0.05, C: -604.4 };

  // Composite -> letter. Eight bands, no minuses. Verified to reproduce every
  // one of the founder's anchor pairs: 5/5 A+, 4/5 A, 4/4 B+, 3/4 B, 3/3 C+,
  // 2/3 C, 2/2 D, 2/1 F, 1/1 F.
  const COMPOSITE_GRADES = [
    [4.7, 'A+'], [4.2, 'A'], [3.8, 'B+'], [3.2, 'B'],
    [2.8, 'C+'], [2.2, 'C'], [1.8, 'D'],
  ];
  const GRADE_ORDER = ['F', 'D', 'C', 'C+', 'B', 'B+', 'A', 'A+'];

  const FLEX_TYPES = {
    WRRB_FLEX: ['RB', 'WR'],
    REC_FLEX: ['WR', 'TE'],
    FLEX: ['RB', 'WR', 'TE'],
    SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'],
  };
  const FLEX_ORDER = ['WRRB_FLEX', 'REC_FLEX', 'FLEX', 'SUPER_FLEX'];

  const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const median = (arr) => {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  // Python's round(): half-to-even, so the port can never diverge on a .5.
  function pyRound(x) {
    const floor = Math.floor(x);
    const diff = x - floor;
    if (diff > 0.5) return floor + 1;
    if (diff < 0.5) return floor;
    return floor % 2 === 0 ? floor : floor + 1;
  }

  // ------------------------------------------------------- weekly rosters

  function weeklyRosters(ownership, maxWeek) {
    const out = {};
    for (let w = 1; w <= maxWeek; w++) out[w] = {};
    for (const pid in ownership) {
      for (const [rid, sw, ew] of ownership[pid]) {
        for (let w = Math.max(1, sw); w <= Math.min(ew, maxWeek); w++) {
          if (!out[w][rid]) out[w][rid] = [];
          out[w][rid].push(pid);
        }
      }
    }
    return out;
  }

  // --------------------------------------------------- replacement ranks

  function deriveRanks(rosterPositions, rosters, pts, played, pos, maxWeek, numTeams) {
    const fixed = {};
    for (const p of SKILL) fixed[p] = rosterPositions.filter((s) => s === p).length;
    const flexSlots = {};
    for (const ft of FLEX_ORDER) {
      flexSlots[ft] = rosterPositions.filter((s) => s === ft).length;
    }

    const counts = { QB: [], RB: [], WR: [], TE: [] };
    for (let w = 1; w <= maxWeek; w++) {
      const wk = { QB: 0, RB: 0, WR: 0, TE: 0 };
      const byRoster = rosters[w] || {};
      for (const rid in byRoster) {
        const pool = { QB: [], RB: [], WR: [], TE: [] };
        for (const pid of byRoster[rid]) {
          const p = pos[pid];
          if (played[pid] && played[pid][w] && SKILL.includes(p)) {
            pool[p].push(pts[pid][w]);
          }
        }
        for (const p of SKILL) pool[p].sort((a, b) => b - a);

        const used = { QB: 0, RB: 0, WR: 0, TE: 0 };
        for (const p of SKILL) used[p] = Math.min(fixed[p], pool[p].length);

        for (const ft of FLEX_ORDER) {
          const n = flexSlots[ft];
          if (!n) continue;
          const bench = [];
          for (const p of FLEX_TYPES[ft]) {
            for (let i = used[p]; i < pool[p].length; i++) bench.push([pool[p][i], p]);
          }
          bench.sort((a, b) => b[0] - a[0]);
          for (const [, p] of bench.slice(0, n)) used[p] += 1;
        }

        for (const p of SKILL) wk[p] += used[p];
      }
      for (const p of SKILL) counts[p].push(wk[p]);
    }

    const ranks = {};
    for (const p of SKILL) {
      ranks[p] = Math.max(1, pyRound(mean(counts[p])) + 1);
    }
    // K and DEF have no flex to simulate: replacement rank is simply one
    // past the number of starting slots league-wide.
    const teams = numTeams || Object.keys(rosters[1] || {}).length || 10;
    for (const p of ['K', 'DEF']) {
      const slots = rosterPositions.filter((s) => s === p).length;
      ranks[p] = slots ? teams * slots + 1 : 0;
    }
    return ranks;
  }

  // ------------------------------------------------------------ baselines

  function buildBaselines(pts, played, pos, ranks, maxWeek) {
    const wk = {};
    for (const pid in pts) {
      const p = pos[pid];
      if (!BASE_POS.includes(p)) continue;
      for (const w in pts[pid]) {
        if (played[pid][w]) {
          const key = `${w}|${p}`;
          if (!wk[key]) wk[key] = [];
          wk[key].push(pts[pid][w]);
        }
      }
    }

    const base = {};
    for (const p of BASE_POS) {
      const N = ranks[p];
      if (!N) continue;                         // position not started in this league
      for (let w = 1; w <= maxWeek; w++) {
        const s = (wk[`${w}|${p}`] || []).slice().sort((a, b) => b - a);
        if (!s.length) { base[`${w}|${p}`] = 0.0; continue; }
        const lo = Math.max(0, N - 1 - Math.floor(BAND / 2));
        const hi = Math.min(s.length, N - 1 + Math.floor(BAND / 2) + 1);
        base[`${w}|${p}`] = hi > lo ? mean(s.slice(lo, hi)) : s[s.length - 1];
      }
    }
    return base;
  }

  // -------------------------------------------------------------- scoring

  /** Weeks `roster` owned `pid` at or after `fromWeek`. */
  function heldWeeks(ownership, pid, roster, fromWeek, maxWeek) {
    const spans = (ownership[pid] || []).filter((s) => s[0] === roster && s[2] >= fromWeek);
    if (!spans.length) return [];
    spans.sort((a, b) => a[1] - b[1]);
    // The span that starts LATEST while still containing fromWeek. A player
    // traded away and re-acquired by the same roster in one week has two
    // spans touching that week — the old one ending, the new one starting —
    // and the new one is the window this acquisition opened. Taking the
    // first match (v4.0) scored trade-backs on a single week and left them
    // ungraded.
    let span = null;
    for (const s of spans) if (s[1] <= fromWeek && fromWeek <= s[2]) span = s;
    // No span covers the trade week itself: accept one that opens the week
    // after (a leg/week alignment quirk), never a pickup months later.
    if (!span) span = spans.find((s) => s[1] === fromWeek + 1) || null;
    if (!span) return [];
    const out = [];
    for (let w = Math.max(1, span[1], fromWeek); w <= Math.min(span[2], maxWeek); w++) out.push(w);
    return out;
  }

  const weight = (w, playoffStart) => (w >= playoffStart ? PLAYOFF_WEIGHT : 1.0);

  /** Weighted points-over-replacement for one player over an explicit week list. */
  function porOver(weeks, pid, ctx) {
    const { pts, played, pos, base, playoffStart } = ctx;
    const p = pos[pid];
    // A position with no baseline (IDP, a K in a league with no K slot, an
    // unknown id) has no honest replacement level, so it carries no value
    // rather than its raw points.
    if (!BASE_POS.includes(p) || base[`1|${p}`] === undefined) return 0;
    let total = 0;
    for (const w of weeks) {
      const b = base[`${w}|${p}`] || 0.0;
      const surplus = (played[pid] && played[pid][w]) ? pts[pid][w] - b : 0.0;
      total += surplus * weight(w, playoffStart);
    }
    return total;
  }

  /**
   * Rest-of-window production for a player from `fromWeek`, regardless of who
   * owned him. Used ONLY as an allocation ratio in the lineage chain — never
   * as a grade level, because asymmetric windows break zero-sum.
   */
  function restOfSeasonPor(pid, fromWeek, ctx) {
    const { pos, maxWeek } = ctx;
    if (!BASE_POS.includes(pos[pid])) return 0;
    const weeks = [];
    for (let w = fromWeek; w <= maxWeek; w++) weeks.push(w);
    return porOver(weeks, pid, ctx);
  }

  /**
   * What a player did AFTER you traded him away — raw fantasy points, not
   * points-over-replacement, because this number is read by a human in a
   * sentence rather than fed to a grade.
   *
   * Split into "for the manager you traded him to" and "for everyone else",
   * which is the whole sting of the line: a player can produce enormously
   * after a trade and barely any of it for your trade partner.
   *
   * Display only. Deliberately NOT used in any grade — the full-season
   * shadow was measured to break the zero-sum invariant by up to 190 POR.
   */
  function afterlife(pid, fromWeek, receiverRoster, ctx) {
    const { pts, played, ownership, maxWeek } = ctx;
    let total = 0, forReceiver = 0, weeks = 0;
    const spans = ownership[pid] || [];
    for (let w = fromWeek; w <= maxWeek; w++) {
      if (!(played[pid] && played[pid][w])) continue;
      const p = (pts[pid] && pts[pid][w]) || 0;
      total += p;
      weeks++;
      // Latest-starting span wins the trade week itself (the old window
      // closes inclusive of it), matching heldWeeks — otherwise "for the
      // receiver" comes up one game short of what he actually started.
      let holder = null;
      for (const s of spans) if (s[1] <= w && w <= s[2]) holder = s;
      if (holder && holder[0] === receiverRoster) forReceiver += p;
    }
    return {
      pid, total, forReceiver, elsewhere: total - forReceiver, weeks,
    };
  }

  function priorForm(pid, week, ctx) {
    const { pts, played, pos, base } = ctx;
    const p = pos[pid];
    if (!p || week <= 1) return null;
    let sum = 0, weeks = 0, nPlayed = 0, rawSum = 0;
    for (let w = 1; w < week; w++) {
      const b = base[`${w}|${p}`] || 0.0;
      if (played[pid] && played[pid][w]) {
        sum += (pts[pid][w] || 0) - b;
        rawSum += pts[pid][w] || 0;
        nPlayed++;
      }
      weeks++;
    }
    if (!weeks) return null;
    return {
      perWeek: sum / weeks, weeks, played: nPlayed, throughWeek: week - 1,
      fppg: nPlayed ? rawSum / nPlayed : null,
    };
  }

  /**
   * What ultimately became of an acquired player on the roster that got him.
   *
   * Reads the same ownership windows `heldWeeks` scores on, so the tag can
   * never disagree with the points printed beside it. Display only.
   *
   *   'held'    still on that roster at the end of the scoring window
   *   'traded'  flipped on in a later trade
   *   'dropped' cut
   *   null      no window found, or an indeterminate one — render no tag
   */
  function disposition(ownership, pid, roster, fromWeek, maxWeek) {
    const spans = (ownership[pid] || []).filter((s) => s[0] === roster && s[2] >= fromWeek);
    if (!spans.length) return null;
    // The LAST window this roster had him in. A player flipped in week 8 and
    // re-acquired in week 10 finished the season held, and that is the
    // honest thing for the card to say.
    let last = spans[0];
    for (const s of spans) if (s[2] > last[2]) last = s;
    if (last[3] === 'season') return { kind: 'held', week: null };
    if (last[3] === 'trade') return { kind: 'traded', week: last[2] };
    if (last[3] === 'drop') return { kind: 'dropped', week: last[2] };
    return null;
  }

  /**
   * Everything about one acquired player, for one roster, from one trade.
   * Now also carries the started-only view that Realized Value is built on.
   */
  function playerDetail(pid, roster, week, ctx) {
    const { ownership, pts, played, pos, base, maxWeek, playoffStart, startedBy, bracketAlive } = ctx;
    const weeks = heldWeeks(ownership, pid, roster, week, maxWeek);
    const p = pos[pid];
    const valued = BASE_POS.includes(p) && base[`1|${p}`] !== undefined;
    // Playoff weeks only exist for a roster that was in the winners bracket,
    // and only while it was still alive. Week 16 for a team that missed the
    // playoffs is a consolation game, and v4.0 was calling those "the weeks
    // that decide things".
    const aliveThrough = (bracketAlive && bracketAlive[roster]) || 0;
    const inPlayoffs = (w) => w >= playoffStart && w <= aliveThrough;
    let por = 0, porRaw = 0, porPo = 0, nPlayed = 0, nMissed = 0, nPo = 0;
    let rawSum = 0;
    // started-only accumulators
    let startedPor = 0, startedWeeks = 0, startedPoints = 0, playoffStartedPoints = 0;
    const porByWeek = {};

    for (const w of weeks) {
      const b = base[`${w}|${p}`] || 0.0;
      let surplus;
      if (played[pid] && played[pid][w]) {
        surplus = valued ? pts[pid][w] - b : 0.0;
        rawSum += pts[pid][w];
        nPlayed++;
      } else {
        surplus = 0.0;
        nMissed++;
      }
      const weighted = surplus * weight(w, playoffStart);
      por += weighted;
      porByWeek[w] = weighted;
      porRaw += surplus;
      if (inPlayoffs(w)) { porPo += surplus; nPo++; }

      const lineup = (startedBy[w] && startedBy[w][roster]) || null;
      if (lineup && Object.prototype.hasOwnProperty.call(lineup, pid)) {
        startedPor += weighted;
        startedWeeks++;
        startedPoints += lineup[pid];
        if (inPlayoffs(w)) playoffStartedPoints += lineup[pid];
      }
    }

    const avgBase = weeks.length
      ? mean(weeks.map((w) => base[`${w}|${p}`] || 0.0))
      : 0.0;

    return {
      pid, pos: p, weeks: weeks.length,
      played: nPlayed, missed: nMissed,
      por, porPlayoff: porPo, playoffWeeks: nPo,
      inBracket: aliveThrough > 0,
      avgBaseline: avgBase,
      porByWeek,
      startedPor, startedWeeks, startedPoints, playoffStartedPoints,
      disposition: disposition(ownership, pid, roster, week, maxWeek),
      porPerWeekAfter: weeks.length ? porRaw / weeks.length : null,
      fppgAfter: nPlayed ? rawSum / nPlayed : null,
      before: priorForm(pid, week, ctx),
    };
  }

  // ----------------------------------------------------------- stoplights

  function productionLight(por, weeks, avgBase) {
    if (!weeks || avgBase <= 0) return null;
    const perWeek = por / weeks;
    if (perWeek >= 0.25 * avgBase) return 1;
    if (perWeek <= -0.25 * avgBase) return -1;
    return 0;
  }

  function availabilityLight(played, weeks) {
    if (!weeks) return null;
    const rate = played / weeks;
    if (rate >= 0.90) return 1;
    if (rate >= 0.70) return 0;
    return -1;
  }

  function playoffLight(porPo, nPo, avgBase) {
    if (!nPo || avgBase <= 0) return null;
    const perWeek = porPo / nPo;
    if (perWeek >= 0.25 * avgBase) return 1;
    if (perWeek <= -0.25 * avgBase) return -1;
    return 0;
  }

  function rollUp(details) {
    const weeks = details.reduce((a, d) => a + d.weeks, 0);
    const played = details.reduce((a, d) => a + d.played, 0);
    const por = details.reduce((a, d) => a + d.por, 0);
    const poWeeks = details.reduce((a, d) => a + d.playoffWeeks, 0);
    const poPor = details.reduce((a, d) => a + d.porPlayoff, 0);
    const withWeeks = details.filter((d) => d.weeks);
    const base = withWeeks.length ? mean(withWeeks.map((d) => d.avgBaseline)) : 0.0;
    return {
      production: productionLight(por, weeks, base),
      availability: availabilityLight(played, weeks),
      playoff: playoffLight(poPor, poWeeks, base),
    };
  }

  // -------------------------------------------------- picks and FAAB value

  /**
   * Fit POR = A * pick^-k + C across this league's own draft.
   *
   * Fitting on overall pick number rather than round matters: round-level
   * averaging from a single 10-team league is pure noise (in one live league
   * round 4 outscored round 1, and round 11 outscored round 3). Slot-level
   * fitting uses all ~150 picks and is monotonic by construction.
   *
   * Deriving this per league is also what makes dynasty and keyword formats
   * price themselves — a rookie-only draft yields a far flatter, lower curve
   * than a redraft of the whole player pool, with no format branch anywhere.
   */
  function fitPickCurve(draftPicks, ctx) {
    if (!Array.isArray(draftPicks) || draftPicks.length < 40) return PICK_CURVE_FALLBACK;
    const xs = [], ys = [];
    for (const p of draftPicks) {
      if (!p.pid || !SKILL.includes(ctx.pos[p.pid])) continue;
      xs.push(p.pickNo);
      ys.push(restOfSeasonPor(p.pid, 1, ctx));
    }
    if (xs.length < 40) return PICK_CURVE_FALLBACK;
    const my = mean(ys);
    const totSS = ys.reduce((a, b) => a + (b - my) * (b - my), 0);
    let best = null;
    for (let i = 1; i <= 24; i++) {
      const k = i / 20;
      const X = xs.map((x) => Math.pow(x, -k));
      const mx = mean(X);
      let num = 0, den = 0;
      for (let j = 0; j < X.length; j++) {
        num += (X[j] - mx) * (ys[j] - my);
        den += (X[j] - mx) * (X[j] - mx);
      }
      if (!den) continue;
      const A = num / den;
      const C = my - A * mx;
      let ss = 0;
      for (let j = 0; j < X.length; j++) {
        const pred = A * X[j] + C;
        ss += (ys[j] - pred) * (ys[j] - pred);
      }
      const r2 = totSS ? 1 - ss / totSS : 0;
      if (!best || r2 > best.r2) best = { r2, k, A, C };
    }
    return best && isFinite(best.A) ? best : PICK_CURVE_FALLBACK;
  }

  function pickSlotValue(curve, pickNo) {
    return curve.A * Math.pow(Math.max(1, pickNo), -curve.k) + curve.C;
  }

  /**
   * Value of a traded draft pick.
   *
   * If the pick's draft is the one we loaded and the slot resolves to a real
   * selection, use what that player actually produced — no discount, because
   * we know what happened. Otherwise price the round off the curve and halve
   * it for uncertainty.
   */
  function pickValue(pick, ctx, curve, numTeams, pickIndex) {
    const teams = numTeams || 10;
    const round = pick.round || 1;
    // Sleeper does not record which slot within the round; the midpoint of
    // the round is the honest estimate.
    const slot = (round - 1) * teams + Math.ceil(teams / 2);
    // A same-season pick resolves only to the selection the receiver actually
    // made in that round. Two picks in one round are told apart by the
    // original owner's draft slot; anything less exact stays an estimate.
    if (pickIndex && String(pick.season) === String(ctx.season)) {
      const cands = pickIndex.picks.filter((d) => d.round === pick.round && d.rosterId === pick.to);
      let hit = cands.length === 1 ? cands[0] : null;
      if (cands.length > 1 && pickIndex.slotToRoster) {
        const slots = Object.keys(pickIndex.slotToRoster)
          .filter((k) => Number(pickIndex.slotToRoster[k]) === Number(pick.original));
        const exact = slots.length === 1
          ? cands.filter((d) => Number(d.draftSlot) === Number(slots[0])) : [];
        if (exact.length === 1) hit = exact[0];
      }
      if (hit) return { value: hit.por, resolved: true, pid: hit.pid, round, slot: hit.pickNo };
    }
    return {
      value: pickSlotValue(curve, slot) * PICK_DISCOUNT,
      resolved: false, pid: null, round, slot,
    };
  }

  /**
   * What a full FAAB budget could realistically have bought this season:
   * the median season value of the league's five best in-season pickups.
   *
   * Anchoring on the single best pickup swings wildly across leagues
   * (115 to 212 POR in live data); median-of-top-5 sits in a tight band
   * (73 to 118) and is the stabler yardstick.
   */
  function faabAnchor(ctx) {
    const { ownership, maxWeek, pos } = ctx;
    const gains = [];
    for (const pid in ownership) {
      if (!SKILL.includes(pos[pid])) continue;
      for (const [, sw, ew, , startKind] of ownership[pid]) {
        if (sw <= 1) continue;                    // not an in-season pickup
        // Only genuine waiver / free-agent adds; a traded-in star is not
        // something FAAB could have bought.
        if (startKind !== 'waiver' && startKind !== 'free_agent') continue;
        const weeks = [];
        for (let w = sw; w <= Math.min(ew, maxWeek); w++) weeks.push(w);
        gains.push(porOver(weeks, pid, ctx));
      }
    }
    gains.sort((a, b) => b - a);
    if (!gains.length) return 0;
    return Math.max(0, median(gains.slice(0, 5)));
  }

  // ------------------------------------------------- trade value (1–5)

  const GRADES = [
    [2.0, 'A+'], [1.4, 'A'], [1.0, 'A-'], [0.7, 'B+'], [0.4, 'B'],
    [0.15, 'B-'], [0.05, 'C+'], [-0.05, 'C'], [-0.15, 'C-'],
    [-0.4, 'D+'], [-0.7, 'D'], [-1.4, 'D-'], [-99, 'F'],
  ];

  function grade(net, nAssets) {
    const scaled = net / Math.max(1, 20 * Math.sqrt(Math.max(1, nAssets)));
    for (const [cut, g] of GRADES) {
      if (scaled >= cut) return g;
    }
    return 'F';
  }

  function tradeValueScore(net, nAssets) {
    const fam = grade(net, nAssets)[0];
    return { A: 5, B: 4, C: 3, D: 2, F: 1 }[fam] || 3;
  }

  // ------------------------------------------------------- lineage chain

  /**
   * What a roster ULTIMATELY extracted from acquiring one player.
   *
   *   value = POR while actually held
   *         + share x (value of everything received when he was flipped)
   *
   * The share is each departed asset's rest-of-window production over the
   * total for the package. Measuring the anatomy of real flips is what chose
   * that rule: the case that actually occurs is a traded-for player packaged
   * with the manager's own drafted and waivered guys (11-15% of all sends),
   * not two acquired stars going out together (about one occurrence per
   * league). Equal-splitting would hand a Nacua-plus-two-scrubs package only
   * a third of the return.
   *
   * Rest-of-window production is used here as a RATIO, not a level. Shares
   * sum to 1, so the total downstream value is unchanged and zero-sum holds.
   */
  function chainedValue(pid, roster, fromWeek, ctx, depth, fromCreated) {
    const direct = porOver(heldWeeks(ctx.ownership, pid, roster, fromWeek, ctx.maxWeek), pid, ctx);
    if (depth >= CHAIN_DEPTH) return direct;

    // The earliest later trade in which this roster sent this player away.
    // Ordered by creation time when known, so a same-week flip is followed.
    const byTime = fromCreated !== null && fromCreated !== undefined;
    let next = null;
    for (const t of ctx.trades) {
      if (byTime) {
        if (!(t.created > fromCreated)) continue;
        if (next && t.created >= next.created) continue;
      } else {
        if (t.week <= fromWeek) continue;
        if (next && t.week >= next.week) continue;
      }
      if (t.assets.some((a) => a.pid === pid && a.from === roster)) next = t;
    }
    if (!next) return direct;

    const sent = next.assets.filter((a) => a.from === roster).map((a) => a.pid);
    const got = next.assets.filter((a) => a.to === roster).map((a) => a.pid);
    const gotPicks = (next.picks || []).filter((p) => p.to === roster);
    const gotFaab = (next.faab || []).filter((f) => f.receiver === roster);
    if (!sent.length || (!got.length && !gotPicks.length && !gotFaab.length)) return direct;

    let downstream = 0;
    for (const gp of got) downstream += chainedValue(gp, roster, next.week, ctx, depth + 1, next.created);
    if (ctx.pickCurve) {
      for (const p of gotPicks) downstream += pickValue(p, ctx, ctx.pickCurve, ctx.numTeams, ctx.pickIndex).value;
    }
    if (ctx.waiverBudget) {
      for (const f of gotFaab) downstream += (f.amount / ctx.waiverBudget) * (ctx.faabAnchor || 0);
    }

    // Allocation weights, with a floor so a bust never takes a negative or
    // zero share. If every departed asset is at the floor the weights carry
    // no information, so fall back to an equal split.
    const FLOOR = 0.1;
    const weights = sent.map((q) => Math.max(FLOOR, restOfSeasonPor(q, next.week, ctx)));
    const total = weights.reduce((a, b) => a + b, 0);
    const allAtFloor = weights.every((w) => w <= FLOOR);
    const idx = sent.indexOf(pid);
    const share = (allAtFloor || !total) ? 1 / sent.length : weights[idx] / total;

    return direct + downstream * share;
  }

  // ---------------------------------------------- realized value (1–5)

  /**
   * Realized Value: what the acquired players actually did IN THE STARTING
   * LINEUP, per started week, against the side's own average baseline.
   *
   * Returns null only when the side acquired no players at all. A side that
   * acquired players and started none of them scores 1 — that is a real
   * outcome, not a missing measurement.
   */
  function realizedValueScore(details) {
    if (!details.length) return null;
    // The WINDOW is how long the longest-held acquisition was around — not
    // the sum across players. Three players held one week each is a one-week
    // window, not a three-week one.
    const windowWeeks = Math.max.apply(null, details.map((d) => d.weeks));
    if (windowWeeks < MIN_WINDOW_WEEKS) return null;   // too brief to grade
    const startedWeeks = details.reduce((a, d) => a + d.startedWeeks, 0);
    if (startedWeeks === 0) {
      // Never starting a player who was available is a lineup decision and
      // scores the floor. Never starting a player who never suited up (a
      // suspension, a season-ending injury) is not — it is a bad outcome,
      // one notch below neutral, and the availability copy tells that story.
      const playedWeeks = details.reduce((a, d) => a + d.played, 0);
      return playedWeeks === 0 ? 2 : 1;
    }

    const withWeeks = details.filter((d) => d.weeks);
    const sideBase = withWeeks.length ? mean(withWeeks.map((d) => d.avgBaseline)) : 0;
    if (!(sideBase > 0)) return null;

    // Divide by OWNED player-weeks, not started ones. Realized Value asks
    // what the trade contributed to the lineup over the time you had it, so
    // a player you rostered for seventeen weeks and started three times is
    // diluted rather than flattered by his three good games.
    const ownedWeeks = details.reduce((a, d) => a + d.weeks, 0);
    const perWeek = details.reduce((a, d) => a + d.startedPor, 0) / Math.max(1, ownedWeeks);
    const step = RV_BUCKET * sideBase;
    if (perWeek >= 1.5 * step) return 5;
    if (perWeek >= 0.5 * step) return 4;
    if (perWeek > -0.5 * step) return 3;
    if (perWeek > -1.5 * step) return 2;
    return 1;
  }

  // ------------------------------------------------------------ composite

  function compositeLetter(tv, rv) {
    const score = (rv === null || rv === undefined) ? tv : 0.6 * tv + 0.4 * rv;
    for (const [cut, g] of COMPOSITE_GRADES) {
      if (score >= cut) return { score, letter: g };
    }
    return { score, letter: 'F' };
  }

  /** Never rank a letter above `cap`. */
  function capGrade(letter, cap) {
    const li = GRADE_ORDER.indexOf(letter), ci = GRADE_ORDER.indexOf(cap);
    if (li < 0 || ci < 0) return letter;
    return li > ci ? cap : letter;
  }

  // --------------------------------------------------------------- fleece

  /**
   * A fleecing: one side was robbed on the ASSET EXCHANGE, and the letters
   * on the card agree.
   *
   * v3 keyed this off the composite letter alone. That stopped working when
   * Realized Value replaced Lineup Impact: a side can be robbed blind and
   * still post neutral realized value (their return contributed nothing, but
   * nothing negative either), which lifts them off the F floor. Measured on
   * live data, the old rule caught 0, 0 and 1 fleecings across three leagues
   * — including missing Nacua-for-A.J.-Brown, the most obvious robbery in the
   * reference league.
   *
   * So the robbery test is Trade Value (5 against 1), which is the axis that
   * actually measures the exchange. The grade test is kept as a second
   * condition so a side wearing a big red FLEECED stamp is never also
   * showing a C — a stamp that contradicts its own letter reads as a broken
   * grader, the same failure the never-started cap fixes.
   *
   * On the reference league this yields trades 1, 2 and 4. v3 also stamped
   * trade 5, where the fleeced manager got 132 points out of Nico Collins;
   * dropping it is the intended consequence of grading what a return
   * actually did rather than only what it cost.
   */
  function detectFleece(sides) {
    const graded = sides.filter((s) => s.grade);
    if (graded.length < 2) return null;
    const top = graded[0];
    const bottom = graded[graded.length - 1];
    const robbed = top.tradeValueScore === 5 && bottom.tradeValueScore === 1;
    if (robbed && FLEECE_WIN.test(top.grade) && FLEECE_LOSS.test(bottom.grade)) {
      return { fleecer: top.rosterId, fleeced: bottom.rosterId };
    }
    return null;
  }

  function formSpotlight(sides) {
    let best = null;
    for (const s of sides) {
      for (const d of s.acquired) {
        if (!d.before || d.before.played < FORM_MIN_WEEKS || d.before.fppg === null) continue;
        if (d.played < FORM_MIN_GAMES_AFTER || d.fppgAfter === null) continue;
        if (!SKILL.includes(d.pos)) continue;   // a kicker's average is not a story
        const swing = d.fppgAfter - d.before.fppg;
        if (Math.abs(swing) < FORM_MIN_SWING) continue;
        if (Math.max(d.before.fppg, d.fppgAfter) < FORM_MIN_PEAK) continue;
        if (!best || Math.abs(swing) > Math.abs(best.swing)) {
          best = {
            pid: d.pid, by: s.rosterId, from: d.from,
            fppgBefore: d.before.fppg, fppgAfter: d.fppgAfter,
            gamesBefore: d.before.played, gamesAfter: d.played,
            throughWeek: d.before.throughWeek, weeksAfter: d.weeks,
            swing,
          };
        }
      }
    }
    return best;
  }

  // ------------------------------------------------------- trade-backs

  /**
   * A trade-and-trade-back: a later deal between the same rosters that sends
   * every player straight back where he came from, with no picks or FAAB
   * in either direction. Live data has these a few days apart (Hood League
   * 2025 has two such pairs). Grading each leg separately gives one
   * ungraded one-week card and one fully graded card for a "trade" that
   * was really a change of heart — so the pair collapses into a single
   * ungraded card, and neither leg touches the ledger.
   *
   * Returns { pairs: Map(firstId -> returnTrade), absorbed: Set(returnId) }.
   */
  function findTradeBacks(trades) {
    const MAX_DAYS = 21;
    const pairs = new Map();
    const absorbed = new Set();
    const hasExtras = (t) => (t.picks && t.picks.length) || (t.faab && t.faab.length);
    const key = (a) => `${a.pid}|${a.from}|${a.to}`;
    for (let i = 0; i < trades.length; i++) {
      const a = trades[i];
      if (absorbed.has(a.id) || pairs.has(a.id) || hasExtras(a) || !a.assets.length) continue;
      const want = new Set(a.assets.map((x) => `${x.pid}|${x.to}|${x.from}`));
      for (let j = i + 1; j < trades.length; j++) {
        const b = trades[j];
        if (absorbed.has(b.id) || pairs.has(b.id) || hasExtras(b)) continue;
        if ((b.created - a.created) / 86400000 > MAX_DAYS) break;
        if (b.assets.length !== a.assets.length) continue;
        if (b.assets.every((x) => want.has(key(x)))) {
          pairs.set(a.id, b);
          absorbed.add(b.id);
          break;
        }
      }
    }
    return { pairs, absorbed };
  }

  /**
   * Stitch ownership back together across each round trip: the original
   * owner's span before the first leg and his span after the return leg
   * become one span, and the other roster's brief window in between is
   * removed. Returns a new ownership map; the dataset is left untouched.
   */
  function mergeRoundTrips(ownership, trades, tradeBacks) {
    if (!tradeBacks.pairs.size) return ownership;
    const out = {};
    for (const pid in ownership) out[pid] = ownership[pid].map((s) => s.slice());
    const byId = {};
    for (const t of trades) byId[t.id] = t;
    for (const [firstId, ret] of tradeBacks.pairs) {
      const first = byId[firstId];
      if (!first) continue;
      for (const a of first.assets) {
        const spans = out[a.pid];
        if (!spans) continue;
        const home = a.from, away = a.to;
        // The owner's span that the first leg closed, and the one the
        // return leg opened.
        const before = spans.find((s) => s[0] === home && s[2] === first.week);
        const after = spans.find((s) => s[0] === home && s[1] === ret.week && s !== before);
        if (!before || !after) continue;
        before[2] = after[2];
        // The merged span now ends where the RETURN leg's span ended, so it
        // inherits that span's cause of death too. Without this a round-trip
        // player reads as "flipped" off the first leg he already came back from.
        before[3] = after[3];
        out[a.pid] = spans.filter((s) => s !== after &&
          !(s[0] === away && s[1] >= first.week && s[2] <= ret.week));
      }
    }
    return out;
  }

  // ------------------------------------------------------ weekly records

  /**
   * Week-by-week records.
   *
   * Regular-season weeks come from the head-to-head matchup rows. Once the
   * playoffs start, the WINNERS BRACKET keeps the count going: every game in
   * it — title path and placement games alike — adds a win and a loss in
   * the last week of its round. Consolation-bracket games are ignored, so a
   * team that lost in round one and then won two toilet-bowl games does not
   * climb past the teams that were still playing for the title.
   *
   * Alongside the record, each roster gets a bracket TIER per week, which is
   * the scoreboard's primary sort key from the first playoff week on:
   *   still alive on the title path .......... 100 (record breaks ties, so
   *                                             a top seed on a bye stays
   *                                             above a team that had to
   *                                             win to get there)
   *   knocked out in round r ................. 50 + r (+0.5 for winning
   *                                             the placement game after,
   *                                             or for losing the final)
   *   never made the winners bracket ......... 0
   * so the champion is the only roster left at 100 when the title game is
   * done, the runner-up sits under them, and everyone else falls in by how
   * deep they went. Before the playoffs the tier is 0 for everyone and the
   * record does the sorting on its own.
   *
   * `regFinal` is the regular-season record only, so validation against
   * Sleeper's roster.settings (which stop at the regular season) still holds.
   */
  function computeRecords(matchupWeeks, rosterIds, playoffStart, maxWeek, bracket) {
    const regSeasonEnd = Math.min(maxWeek, playoffStart - 1);
    const running = {};
    const byWeek = {};
    const tierByWeek = {};
    const path = {};      // rid -> {wins, out (round eliminated), placementWin}
    for (const rid of rosterIds) {
      running[rid] = { wins: 0, losses: 0, ties: 0 };
      byWeek[rid] = [];
      tierByWeek[rid] = [];
      path[rid] = { inBracket: false, wins: 0, out: null, placement: 0 };
    }
    const weekMap = {};
    for (const mw of matchupWeeks || []) weekMap[mw.week] = mw.rows;

    // Bracket games, credited in the final week of their round. When Sleeper
    // has not recorded a winner yet (season in progress), decide it from the
    // matchup points over the round's weeks.
    const gamesByWeek = {};
    for (const g of bracket || []) {
      if (g.t1 === null || g.t2 === null || !g.weeks || !g.weeks.length) continue;
      if (!running[g.t1] || !running[g.t2]) continue;
      path[g.t1].inBracket = true;
      path[g.t2].inBracket = true;
      const decideWeek = g.weeks[g.weeks.length - 1];
      if (decideWeek > maxWeek) continue;
      let winner = g.winner, loser = g.loser;
      if (winner === null || loser === null) {
        let p1 = 0, p2 = 0, any = false;
        for (const w of g.weeks) {
          for (const row of weekMap[w] || []) {
            if (row.rosterId === g.t1) { p1 += row.points || 0; any = true; }
            if (row.rosterId === g.t2) { p2 += row.points || 0; any = true; }
          }
        }
        if (!any || p1 === p2) continue;
        winner = p1 > p2 ? g.t1 : g.t2;
        loser = winner === g.t1 ? g.t2 : g.t1;
      }
      if (!gamesByWeek[decideWeek]) gamesByWeek[decideWeek] = [];
      gamesByWeek[decideWeek].push({ round: g.round, placement: g.placement, winner, loser });
    }

    let regFinal = null;
    for (let w = 1; w <= maxWeek; w++) {
      if (w <= regSeasonEnd) {
        const groups = {};
        for (const row of weekMap[w] || []) {
          if (row.matchupId === null || row.matchupId === undefined) continue;
          if (!groups[row.matchupId]) groups[row.matchupId] = [];
          groups[row.matchupId].push(row);
        }
        for (const mid in groups) {
          const gp = groups[mid];
          if (gp.length !== 2) continue;
          const [a, b] = gp;
          if (!running[a.rosterId] || !running[b.rosterId]) continue;
          if (a.points > b.points) { running[a.rosterId].wins++; running[b.rosterId].losses++; }
          else if (b.points > a.points) { running[b.rosterId].wins++; running[a.rosterId].losses++; }
          else { running[a.rosterId].ties++; running[b.rosterId].ties++; }
        }
      }
      if (w === regSeasonEnd) {
        regFinal = {};
        for (const rid of rosterIds) regFinal[rid] = Object.assign({}, running[rid]);
      }
      // Playoff games decided this week.
      for (const g of gamesByWeek[w] || []) {
        running[g.winner].wins++;
        running[g.loser].losses++;
        if (g.placement === null || g.placement === 1) {
          // Championship path.
          path[g.winner].wins++;
          path[g.loser].out = g.round;
          // Losing the title game is still the second-best finish there is.
          if (g.placement === 1) path[g.loser].placement = 0.5;
        } else {
          path[g.winner].placement = 0.5;
        }
      }
      for (const rid of rosterIds) {
        const r = running[rid];
        byWeek[rid].push({ w: r.wins, l: r.losses, t: r.ties });
        const p = path[rid];
        let tier = 0;
        if (w >= playoffStart && p.inBracket) {
          tier = p.out === null ? 100 : 50 + p.out + p.placement;
        }
        tierByWeek[rid].push(tier);
      }
    }

    const final = {};
    for (const rid of rosterIds) final[rid] = Object.assign({}, running[rid]);
    if (!regFinal) regFinal = final;
    return { byWeek, tierByWeek, final, regFinal, regSeasonEnd };
  }

  /** Points-for per roster per week, for ranking the scoreboard by record. */
  function pointsFor(matchupWeeks, rosterIds, maxWeek) {
    const out = {};
    for (const rid of rosterIds) out[rid] = 0;
    for (const mw of matchupWeeks || []) {
      if (mw.week > maxWeek) continue;
      for (const row of mw.rows || []) {
        if (out[row.rosterId] === undefined) continue;
        out[row.rosterId] += row.points || 0;
      }
    }
    return out;
  }

  // ------------------------------------------------------------- analyze

  function analyze(dataset) {
    const { meta, pts, played, pos, trades } = dataset;
    const maxWeek = meta.maxWeek;
    const playoffStart = meta.playoffWeekStart;

    // A season with nothing played produces no honest grades. Bail rather
    // than render a page of zeroes, which is what v3 did.
    if (meta.noGamesPlayed || maxWeek < MIN_WINDOW_WEEKS) {
      return {
        meta, empty: true,
        emptyReason: meta.noGamesPlayed ? 'no-games' : 'too-early',
        trades: [], leaderboard: [], timeline: null,
        records: dataset.rosterRecords || {}, champion: null,
      };
    }

    // Trade-backs are found first, because a round trip also has to be
    // erased from the ownership windows: a player who left and came back in
    // the same week would otherwise show two spans for his real owner, and
    // any EARLIER trade that brought him in would be scored only up to the
    // week he briefly left.
    const tradeBacks = findTradeBacks(trades);
    const gradable = trades.filter((t) => !tradeBacks.absorbed.has(t.id));
    const ownership = mergeRoundTrips(dataset.ownership, trades, tradeBacks);
    const rosters = weeklyRosters(ownership, maxWeek);
    const ranks = deriveRanks(meta.rosterPositions, rosters, pts, played, pos, maxWeek, meta.numTeams);
    const base = buildBaselines(pts, played, pos, ranks, maxWeek);

    // week -> rosterId -> {pid: pointsScoredInLineup}
    const startedBy = {};
    for (const mw of dataset.matchups || []) {
      startedBy[mw.week] = {};
      for (const row of mw.rows || []) startedBy[mw.week][row.rosterId] = row.started || {};
    }

    const ctx = {
      ownership, pts, played, pos, base, maxWeek, playoffStart, startedBy,
      // The lineage chain must not follow a player through a round trip.
      trades: gradable.filter((t) => !tradeBacks.pairs.has(t.id)),
      season: meta.season, bracketAlive: dataset.bracketAlive || {},
    };

    const pickCurve = fitPickCurve(dataset.draftPicks, ctx);
    const anchor = faabAnchor(ctx);

    // Actual selections, so a same-season pick resolves to the real player
    // the receiver drafted instead of a curve estimate.
    const pickIndex = {
      picks: (dataset.draftPicks || []).filter((p) => p.pid).map((p) => ({
        round: p.round, rosterId: p.rosterId, draftSlot: p.draftSlot, pickNo: p.pickNo,
        pid: p.pid, por: restOfSeasonPor(p.pid, 1, ctx),
      })),
      slotToRoster: (dataset.draft && dataset.draft.slotToRoster) || null,
    };
    // The lineage chain values picks and FAAB received in a flip.
    Object.assign(ctx, {
      pickCurve, pickIndex, numTeams: meta.numTeams,
      faabAnchor: anchor, waiverBudget: meta.waiverBudget,
    });

    const avgBaseline = {};
    for (const p of BASE_POS) {
      if (!ranks[p]) continue;
      const vals = [];
      for (let w = 1; w <= maxWeek; w++) vals.push(base[`${w}|${p}`] || 0);
      avgBaseline[p] = mean(vals);
    }

    const allRosterIds = Object.keys(dataset.rosterOwner || {}).map(Number);

    const season = {};
    const weeklyNet = {};
    const bumpWeekly = (rid, w, v) => {
      if (!weeklyNet[rid]) weeklyNet[rid] = {};
      weeklyNet[rid][w] = (weeklyNet[rid][w] || 0) + v;
    };

    const fleeceLog = {};
    const logFleece = (rid, bucket, entry) => {
      if (!fleeceLog[rid]) fleeceLog[rid] = { committed: [], suffered: [] };
      fleeceLog[rid][bucket].push(entry);
    };


    const tradeResults = gradable.map((t, idx) => {
      const returned = tradeBacks.pairs.get(t.id) || null;
      const net = {};
      const direct = {};   // unchained: what was held, plus picks and FAAB
      const acquired = {};
      const gaveUp = {};
      // A round trip never touches the ledger: nothing changed hands for
      // longer than it took to change minds.
      const bumpDirect = (rid, v) => { if (!returned) direct[rid] = (direct[rid] || 0) + v; };
      const bumpWeeklyT = (rid, w, v) => { if (!returned) bumpWeekly(rid, w, v); };

      // --- players ------------------------------------------------------
      for (const a of t.assets) {
        const d = playerDetail(a.pid, a.to, t.week, ctx);
        d.from = a.from;
        // Trade Value uses the CHAINED figure so a quick flip no longer
        // shrinks what the trade was worth. Both sides get the same number,
        // which is what keeps the ledger zero-sum.
        d.chained = chainedValue(a.pid, a.to, t.week, ctx, 0, t.created);
        if (!acquired[a.to]) acquired[a.to] = [];
        acquired[a.to].push(d);
        net[a.to] = (net[a.to] || 0) + d.chained;
        bumpDirect(a.to, d.por);
        for (const w in d.porByWeek) bumpWeeklyT(a.to, Number(w), d.porByWeek[w]);
        if (a.from !== null && a.from !== undefined) {
          net[a.from] = (net[a.from] || 0) - d.chained;
          bumpDirect(a.from, -d.por);
          for (const w in d.porByWeek) bumpWeeklyT(a.from, Number(w), -d.porByWeek[w]);
          if (!gaveUp[a.from]) gaveUp[a.from] = [];
          gaveUp[a.from].push(a.pid);
        }
      }

      // --- draft picks --------------------------------------------------
      const pickDetails = [];
      for (const p of t.picks || []) {
        const v = pickValue(p, ctx, pickCurve, meta.numTeams, pickIndex);
        // Sleeper can omit previous_owner_id; the original owner sent it then
        // (same fallback as copy.js). Stored as `from` so the sender's card
        // (picksSent) matches the ledger.
        const sender = (p.from === null || p.from === undefined) ? p.original : p.from;
        const detail = {
          season: p.season, round: p.round, to: p.to, from: sender,
          original: p.original, value: v.value, resolved: v.resolved, pid: v.pid,
        };
        pickDetails.push(detail);
        // An unknown sender or a self-send is not scored at all, so the
        // ledger stays zero-sum.
        if (sender === null || sender === undefined || sender === p.to) continue;
        if (p.to !== null && p.to !== undefined) {
          net[p.to] = (net[p.to] || 0) + v.value;
          bumpDirect(p.to, v.value);
          bumpWeeklyT(p.to, Math.max(1, t.week), v.value);
          net[sender] = (net[sender] || 0) - v.value;
          bumpDirect(sender, -v.value);
          bumpWeeklyT(sender, Math.max(1, t.week), -v.value);
        }
      }

      // --- FAAB ---------------------------------------------------------
      const faabDetails = [];
      for (const f of t.faab || []) {
        const pct = meta.waiverBudget ? (f.amount / meta.waiverBudget) : 0;
        const value = pct * anchor;
        faabDetails.push({ sender: f.sender, receiver: f.receiver, amount: f.amount, pct, value });
        if (f.receiver !== null && f.receiver !== undefined) {
          net[f.receiver] = (net[f.receiver] || 0) + value;
          bumpDirect(f.receiver, value);
          bumpWeeklyT(f.receiver, Math.max(1, t.week), value);
        }
        if (f.sender !== null && f.sender !== undefined) {
          net[f.sender] = (net[f.sender] || 0) - value;
          bumpDirect(f.sender, -value);
          bumpWeeklyT(f.sender, Math.max(1, t.week), -value);
        }
      }

      // A trade can now have sides that received only picks or FAAB.
      const nAssets = Math.max(1, t.assets.length + (t.picks || []).length + (t.faab || []).length);

      const sides = Object.keys(net)
        .map(Number)
        .sort((a, b) => net[b] - net[a])
        .map((rid) => {
          const details = (acquired[rid] || []).slice().sort((a, b) => b.por - a.por);
          const tv = tradeValueScore(net[rid], nAssets);
          const rv = realizedValueScore(details);

          const ownedWeeks = details.reduce((a, d) => a + d.weeks, 0);
          const startedWeeks = details.reduce((a, d) => a + d.startedWeeks, 0);
          const playedWeeks = details.reduce((a, d) => a + d.played, 0);
          // Window length is the longest single holding, not the sum across
          // players — otherwise a three-for-one flipped a week later looks
          // like a three-week window.
          const windowWeeks = details.length
            ? Math.max.apply(null, details.map((d) => d.weeks)) : 0;
          const tooBrief = details.length > 0 && windowWeeks < MIN_WINDOW_WEEKS;
          // The never-started cap is about a CHOICE, so it needs a player
          // who was actually available to start.
          const neverAvailable = details.length > 0 && playedWeeks === 0 && !tooBrief;
          const neverStarted = details.length > 0 && startedWeeks === 0
            && playedWeeks > 0 && windowWeeks >= NEVER_STARTED_CAP_WEEKS;

          const comp = compositeLetter(tv, rv);
          let letter = comp.letter;
          if (returned) letter = null;   // round trip: no verdict, by design
          // Winning the value and never deploying it is not "Solid".
          if (neverStarted) letter = capGrade(letter, NEVER_STARTED_CAP);
          // Getting nothing at all out of a haul — he never suited up — is
          // not "Solid" either, even when the exchange itself was won.
          if (neverAvailable && windowWeeks >= NEVER_STARTED_CAP_WEEKS) letter = capGrade(letter, 'C+');
          // Below the minimum window there is nothing honest to say.
          if (tooBrief) letter = null;

          return {
            rosterId: rid,
            net: returned ? 0 : net[rid],
            tradeValueScore: tv,
            realizedValueScore: rv,
            composite: comp.score,
            grade: letter,
            gradeUncapped: comp.letter,
            tooBrief, neverStarted, neverAvailable,
            ownedWeeks, startedWeeks, playedWeeks, windowWeeks,
            inBracket: !!(dataset.bracketAlive && dataset.bracketAlive[rid]),
            netDirect: direct[rid] || 0,
            tradedBack: !!returned,
            startedPoints: details.reduce((a, d) => a + d.startedPoints, 0),
            playoffStartedPoints: details.reduce((a, d) => a + d.playoffStartedPoints, 0),
            picks: pickDetails.filter((p) => p.to === rid),
            picksSent: pickDetails.filter((p) => p.from === rid),
            faabIn: faabDetails.filter((f) => f.receiver === rid),
            faabOut: faabDetails.filter((f) => f.sender === rid),
            gaveUp: (gaveUp[rid] || []).slice(),
            // The mirror column. Under opaque grading the card cannot show a
            // Trade Value score, so what a side GAVE UP is the only thing
            // that explains a low letter next to a productive haul. Rendering
            // a card without this reads as a broken grader.
            gaveUpDetail: (t.assets || [])
              .filter((a) => a.from === rid)
              .map((a) => Object.assign(
                { pid: a.pid, to: a.to, pos: pos[a.pid] },
                afterlife(a.pid, t.week, a.to, ctx)
              ))
              .sort((a, b) => b.total - a.total),
            lights: details.length ? rollUp(details) : null,
            fleece: null,
            acquired: details.map((d) => Object.assign({}, d, {
              lights: {
                production: productionLight(d.por, d.weeks, d.avgBaseline),
                availability: availabilityLight(d.played, d.weeks),
                playoff: playoffLight(d.porPlayoff, d.playoffWeeks, d.avgBaseline),
              },
            })),
          };
        });

      // The season ledger sums the DIRECT figure, not the chained one. The
      // chain exists to give one deal credit for what its haul was later
      // flipped into; summing chained nets across a season would count that
      // later haul twice (once here, once in the flip's own card). Direct
      // nets are what actually happened, they are still zero-sum, and they
      // are what the scoreboard's weekly bars are built from — so the final
      // frame now equals the leaderboard exactly.
      for (const s of sides) season[s.rosterId] = (season[s.rosterId] || 0) + s.netDirect;

      const index = idx + 1;
      const fleece = returned ? null : detectFleece(sides);
      if (fleece) {
        for (const s of sides) {
          if (s.rosterId === fleece.fleecer) s.fleece = 'fleecer';
          else if (s.rosterId === fleece.fleeced) s.fleece = 'fleeced';
        }
        // The week rides along so the scoreboard can pin the badge to the
        // week the deal actually happened instead of showing it from kickoff.
        logFleece(fleece.fleecer, 'committed', { tradeIndex: index, week: t.week, otherRosterId: fleece.fleeced });
        logFleece(fleece.fleeced, 'suffered', { tradeIndex: index, week: t.week, otherRosterId: fleece.fleecer });
      }

      return {
        index, id: t.id, week: t.week, leg: t.leg, created: t.created,
        nAssets, nTeams: sides.length, sides,
        fleece,
        // The return leg, when this deal was undone.
        roundTrip: returned ? {
          id: returned.id, week: returned.week, created: returned.created,
          days: Math.max(0, Math.round((returned.created - t.created) / 86400000)),
        } : null,
        formSpotlight: returned ? null : formSpotlight(sides),
        faab: faabDetails, picks: pickDetails, released: t.released,
      };
    });

    const leaderboard = Object.keys(season)
      .map(Number)
      .sort((a, b) => season[b] - season[a])
      .map((rid) => ({
        rosterId: rid,
        net: season[rid],
        fleecings: (fleeceLog[rid] && fleeceLog[rid].committed) || [],
        fleecedIn: (fleeceLog[rid] && fleeceLog[rid].suffered) || [],
      }));

    // ---- timeline -------------------------------------------------------
    const cumNet = {};
    for (const rid of allRosterIds) {
      const arr = [];
      let run = 0;
      for (let w = 1; w <= maxWeek; w++) {
        run += (weeklyNet[rid] && weeklyNet[rid][w]) || 0;
        arr.push(run);
      }
      cumNet[rid] = arr;
    }

    const rec = computeRecords(dataset.matchups, allRosterIds, playoffStart, maxWeek,
      dataset.winnersBracket);

    // Sleeper's roster.settings stop at the regular season, so validate the
    // regular-season slice only; the playoff games on top of it come from
    // the bracket, which is Sleeper's own record of who won.
    let recordsValid = true;
    const recordMismatches = [];
    for (const rid of allRosterIds) {
      const ours = rec.regFinal[rid];
      const theirs = (dataset.rosterRecords || {})[rid];
      if (!theirs) continue;
      if (ours.wins !== theirs.wins || ours.losses !== theirs.losses || ours.ties !== theirs.ties) {
        recordsValid = false;
        recordMismatches.push({ rosterId: rid, computed: ours, sleeper: theirs });
      }
    }

    const timeline = {
      maxWeek,
      playoffStart,
      regSeasonEnd: rec.regSeasonEnd,
      rosterIds: allRosterIds,
      cumNet,
      recordsByWeek: rec.byWeek,
      // Winners-bracket standing per week (0 before the playoffs). The
      // scoreboard sorts on this first once the bracket starts, so the
      // champion ends the replay in the top spot regardless of record.
      bracketTierByWeek: rec.tierByWeek,
      // Full-season records (regular season + winners bracket) for the
      // final frame and the fallback path.
      finalRecords: rec.final,
      // The scoreboard now ranks by record, so it needs a tiebreak that does
      // not fall back to trade net. Points-for is the conventional one.
      pointsFor: pointsFor(dataset.matchups, allRosterIds, maxWeek),
      recordsValid,
      recordMismatches,
    };

    const champion = meta.seasonComplete && meta.championRosterId ? meta.championRosterId : null;

    return {
      meta, empty: false, ranks, avgBaseline,
      trades: tradeResults, leaderboard, timeline,
      records: dataset.rosterRecords || {},
      bracketAlive: dataset.bracketAlive || {},
      champion,
      valuation: {
        pickCurve, faabAnchor: anchor,
        pickCurveDerived: pickCurve !== PICK_CURVE_FALLBACK,
      },
    };
  }

  const api = {
    analyze, deriveRanks, buildBaselines, weeklyRosters, heldWeeks, disposition,
    playerDetail, priorForm, productionLight, availabilityLight, playoffLight,
    rollUp, grade, tradeValueScore, realizedValueScore, chainedValue, afterlife,
    restOfSeasonPor, compositeLetter, capGrade, detectFleece, formSpotlight,
    computeRecords, fitPickCurve, pickSlotValue, faabAnchor, findTradeBacks, mergeRoundTrips,
    SKILL, BASE_POS, BAND, PLAYOFF_WEIGHT, FORM_MIN_WEEKS, RV_BUCKET, CHAIN_DEPTH,
    PICK_DISCOUNT, MIN_WINDOW_WEEKS, COMPOSITE_GRADES, GRADE_ORDER,
  };
  global.SleeperScoring = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
