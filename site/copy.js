/* =========================================================================
 * copy.js — every word of generated voice lives here.  [v4]
 *
 * The rendering layer asks this module for text; it never writes its own
 * jokes. Tune the voice here without touching math or markup.
 *
 * House rules:
 *   - Roast the trade, never the person.
 *   - Specific beats clever. Name the player who decided it.
 *   - Let the numbers do the work.
 *   - Vary the structure. Blowouts, coin flips, and boomerang trades are
 *     different kinds of funny.
 *   - Clean enough to screenshot anywhere.
 *
 * v4 — THIS FILE IS NOW LOAD-BEARING. The card shows a letter and a verdict
 * word; it never shows the underlying scores. That means the evidence has to
 * justify the letter on its own. Two rules follow from it:
 *
 *   GUARANTEED EVIDENCE. Every graded side produces at least one evidence
 *   line pointing the same way as its letter. evidenceFor() cannot return an
 *   empty list for a graded side.
 *
 *   BOTH LEDGERS. What a side GAVE UP is always available to the renderer,
 *   because a low grade beside a productive haul reads as a broken grader
 *   unless the reader can see what left the building.
 * ========================================================================= */
(function (global) {
  'use strict';

  // Stable pseudo-random pick so a given trade always gets the same line.
  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  // v5.0 — mid-season wording. render.js calls setSeasonState(meta) before
  // asking for any text; LIVE is the last graded week while a season is
  // unfinished, null once it is over. "The rest of the way" is a lie in
  // week 10.
  let LIVE = null;
  function setSeasonState(meta) {
    LIVE = meta && !meta.seasonComplete ? (meta.maxWeek || null) : null;
  }
  // v5.5: the finished-season branch had printed a literal "${ROW()}" on
  // every completed season's card since v5.0.
  const ROW = () => (LIVE ? 'since the deal' : 'the rest of the way');
  const ROS = () => (LIVE ? 'since the deal' : 'over the rest of the season');
  const ALL = () => (LIVE ? 'so far this season' : 'all season');
  // A trade too recent to have two graded weeks yet. Ungraded because the
  // calendar hasn't caught up, not because anyone flipped anything.
  const isFresh = (trade) => !!(LIVE && trade && typeof trade.week === 'number' && trade.week + 1 > LIVE);

  const pick = (arr, seed) => arr[hashStr(String(seed)) % arr.length];

  // The methodology quotes the playoff weight scoring.js actually uses. In
  // Node each site/ copy reads its own sibling, not whichever loaded last.
  const SCORING = (typeof module !== 'undefined' && module.exports && typeof require === 'function')
    ? require('./scoring.js') : global.SleeperScoring;
  const PLAYOFF_PCT = Math.round((((SCORING && SCORING.PLAYOFF_WEIGHT) || 1.15) - 1) * 100);
  const f1 = (x) => (x >= 0 ? '+' : '') + x.toFixed(1);
  const abs1 = (x) => Math.abs(x).toFixed(1);
  const r0 = (x) => Math.round(x).toLocaleString();
  // "1 point", "31 points" — the evidence lines are read as English.
  const pts = (x) => `${r0(x)} point${Math.round(x) === 1 ? '' : 's'}`;
  const pl = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;

  const NUM = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const NUM_CAP = NUM.map((w) => w[0].toUpperCase() + w.slice(1));

  /** 1 -> "1st", 2 -> "2nd", 3 -> "3rd", 4 -> "4th"… */
  function ord(n) {
    const v = Number(n);
    if (!isFinite(v)) return String(n);
    const t = v % 100;
    if (t >= 11 && t <= 13) return `${v}th`;
    return `${v}${['th', 'st', 'nd', 'rd'][v % 10] || 'th'}`;
  }

  // ------------------------------------------------------- verdict words
  // The verdict word does the job the numbers used to. C is deliberately
  // "Came up short" rather than "A wash": on a zero-sum axis C is almost
  // always the losing side of a deal, not an even one.

  const VERDICTS = {
    'A+': 'Heist',
    'A': 'Clear win',
    'B+': 'Good business',
    'B': 'Solid',
    'C+': 'Fine',
    'C': 'Came up short',
    'D': 'Regret',
    'F': 'Disaster',
  };
  const verdictWord = (grade) => (grade ? VERDICTS[grade] || '' : 'No verdict');

  // ------------------------------------------------------------ analysis

  /** Facts worth joking about, extracted once per trade. */
  function tradeFacts(trade, allTrades, names) {
    const sides = trade.sides;
    const graded = sides.filter((s) => s.grade);
    const winner = sides[0];
    const loser = sides[sides.length - 1];
    const margin = winner.net;
    // Both graded sides came out ahead on their own terms (Realized Value is
    // per-side, so this is possible): the story is the rare trade with no
    // victim, not "X ended up ahead".
    const bothWon = graded.length >= 2 && graded.every((s) => /^[AB]/.test(s.grade));

    const allAcquired = sides.flatMap((s) =>
      s.acquired.map((d) => Object.assign({}, d, { by: s.rosterId })));
    const best = allAcquired.length
      ? allAcquired.reduce((a, b) => (b.por > a.por ? b : a)) : null;
    const worst = allAcquired.length
      ? allAcquired.reduce((a, b) => (b.por < a.por ? b : a)) : null;

    // A side whose haul was genuinely good but who still lost the trade.
    const greenButLost = sides.find((s) =>
      s.lights && s.lights.production === 1 && s.grade && /^[DF]/.test(s.grade));

    const injuryLoser = loser.grade && /^[DF]/.test(loser.grade) && loser.lights &&
      loser.lights.availability === -1;

    const rentals = allAcquired.filter((d) => d.weeks <= 1);

    // A side that won the asset exchange and never used the player.
    const wasted = sides.find((s) => s.neverStarted);

    // Boomerang: an asset that literally went BACK.
    let boomerang = null;
    let reTraded = null;
    for (const later of allTrades) {
      if (later.created <= trade.created) continue;
      if (later.roundTrip) continue;   // an undone deal is not a destination
      for (const ls of later.sides) {
        for (const d2 of ls.acquired) {
          for (const s of sides) {
            const d1 = s.acquired.find((od) => od.pid === d2.pid);
            if (!d1) continue;
            const days = Math.round((later.created - trade.created) / 86400000);
            if (d2.from !== s.rosterId) continue;   // someone else moved him later (waiver, drop) — not this deal's story
            if (ls.rosterId === d1.from) {
              if (!boomerang) boomerang = { pid: d2.pid, days, laterIndex: later.index };
            } else if (!reTraded) {
              reTraded = { pid: d2.pid, laterIndex: later.index };
            }
          }
        }
      }
    }

    const winnerBest = winner.acquired.length
      ? winner.acquired.reduce((a, b) => (b.por > a.por ? b : a)) : null;
    // Won by subtraction: the winner's haul was worth little or nothing, and
    // the margin came from what the loser took on — a bust, or a player who
    // never left the bench. Zero-sum makes that a "win"; the copy has to
    // say so or the letter looks like it was awarded for a kicker.
    const winnerHaulPor = winner.acquired.reduce((a, d) => a + d.por, 0);
    const loserWorst = loser.acquired.length
      ? loser.acquired.reduce((a, b) => (b.por < a.por ? b : a)) : null;
    // Only when the story is unambiguous: the loser's worst acquisition
    // never left the bench, or never played. A merely mediocre player on the
    // other side is not a "what left was the problem" story.
    const bySubtraction = winner.grade && loserWorst && margin > 0
      && winnerHaulPor < 0.5 * margin && loserWorst.por < -0.5 * margin
      && ((loserWorst.startedWeeks === 0 && loserWorst.played >= 2) || loserWorst.played === 0);
    const loserBest = loser.acquired.length
      ? loser.acquired.reduce((a, b) => (b.por > a.por ? b : a)) : null;

    return {
      winner, loser, margin, best, worst, greenButLost, injuryLoser,
      rentals, boomerang, reTraded, winnerBest, loserBest, wasted, bothWon,
      bySubtraction, loserWorst,
      allGraded: graded.length === sides.length,
      ungraded: sides.length - graded.length,
      isBlowout: !!trade.fleece,
      // Close only if the losing side wasn't handed a D or F — "nobody won
      // anything" next to a Regret grade reads as a contradiction.
      isClose: winner.grade && /^C/.test(winner.grade) && !(loser.grade && /^[DF]/.test(loser.grade)),
      threeTeam: sides.length >= 3,
      n: names,
    };
  }

  // ------------------------------------------------ evidence (v4, required)

  /**
   * The evidence lines under one side's letter, most explanatory first.
   *
   * Under opaque grading this list IS the justification — there is no score
   * on the card to reconcile a surprising letter against. The list is never
   * empty for a graded side: the final fallback compares what came in
   * against what went out, which always exists.
   */
  function evidenceFor(side, trade, names, meta) {
    const pn = (pid) => names.player(pid);
    const nm = (rid) => names.manager(rid);
    const out = [];

    // 1. Never started — the loudest fact there is, and the reason the
    //    letter is capped.
    if (side.neverStarted) {
      const who = side.acquired.map((d) => pn(d.pid));
      const d0 = side.acquired[0];
      // Say how many weeks he was actually available, when that differs
      // from how long he was owned — "never started" over six weeks reads
      // very differently when he was hurt for four of them.
      const avail = d0 && d0.played < d0.weeks
        ? ` He was healthy for ${d0.played} of them and sat for all ${d0.played}.`
        : '';
      out.push({
        kind: 'never-started',
        tone: 'bad',
        text: who.length === 1
          ? `${who[0]} never started a single week for ${nm(side.rosterId)}: ${pl(side.windowWeeks, 'week')} on the roster, zero starts.${avail}`
          : `Not one of these players ever cracked ${nm(side.rosterId)}'s starting lineup — ${pl(side.windowWeeks, 'week')} of roster space with nothing to show for it.`,
      });
    } else if (side.neverAvailable) {
      // Not a lineup decision — the player never suited up while owned.
      const who = side.acquired.map((d) => pn(d.pid));
      out.push({
        kind: 'never-available',
        tone: 'bad',
        text: who.length === 1
          ? `${who[0]} didn't play a single one of the ${pl(side.windowWeeks, 'week')} ${nm(side.rosterId)} owned him. Nothing to start; nothing to judge him on.`
          : `None of these players played a down while ${nm(side.rosterId)} owned them.`,
      });
    }

    // 1b. A single acquisition that sat the whole time, on a side that did
    //     start something else. This is the line that explains most of the
    //     C grades on winning sides: "you got the better player and left him
    //     on the bench."
    if (!side.neverStarted && !side.neverAvailable) {
      const benchWarmers = side.acquired
        .filter((d) => d.startedWeeks === 0 && d.played >= 3)
        .sort((a, b) => b.played - a.played);
      if (benchWarmers.length) {
        const b = benchWarmers[0];
        out.push({
          kind: 'benched',
          tone: 'bad',
          text: `${pn(b.pid)} was healthy for ${pl(b.played, 'week')} on ${nm(side.rosterId)}'s roster and never once made the starting lineup.`,
        });
      } else if (side.acquired.length && side.startedWeeks === 0 && side.playedWeeks > 0 && !side.tooBrief) {
        // Short window, nobody started — below the cap threshold but still
        // the fact that explains the letter.
        const who = side.acquired[0];
        out.push({
          kind: 'benched',
          tone: 'bad',
          text: `${pn(who.pid)} never made ${nm(side.rosterId)}'s lineup in the ${pl(side.windowWeeks, 'week')} he was there.`,
        });
      }
    }

    // 2. Playoff hero or playoff no-show.
    // A single point in a playoff week is not a story. Only call it out when
    // it is enough to have plausibly mattered.
    const PLAYOFF_FLOOR = 10;
    const playoffMen = side.acquired
      .filter((d) => d.playoffStartedPoints >= PLAYOFF_FLOOR)
      .sort((a, b) => b.playoffStartedPoints - a.playoffStartedPoints);
    const anyPlayoffWeeks = side.acquired.some((d) => d.playoffWeeks > 0);
    if (playoffMen.length) {
      const h = playoffMen[0];
      out.push({
        kind: 'playoff',
        tone: 'good',
        text: `${pn(h.pid)} put ${pts(h.playoffStartedPoints)} in ${nm(side.rosterId)}'s lineup during the playoffs — the weeks that decide things.`,
      });
    } else if (anyPlayoffWeeks && side.startedPoints > 0) {
      // Only meaningful if the side actually still owned these players once
      // the bracket started.
      out.push({
        kind: 'playoff-absent',
        tone: 'bad',
        text: `Still on the roster when the playoffs started, and contributed next to nothing once they did.`,
      });
    }

    // 3. Headline production actually delivered to the lineup.
    const started = side.acquired
      .filter((d) => d.startedPoints > 0)
      .sort((a, b) => b.startedPoints - a.startedPoints);
    if (started.length && !side.neverStarted) {
      const h = started[0];
      // "Benched" only counts weeks he was healthy and still sat. A player
      // who missed seven weeks hurt was not benched for them.
      const benched = Math.max(0, (h.played || 0) - h.startedWeeks);
      const tail = benched >= 2 && benched >= 0.4 * h.weeks
        ? ` — benched for ${pl(benched, 'healthy week')}`
        : '';
      out.push({
        kind: 'production',
        tone: h.startedPoints > 100 ? 'good' : 'flat',
        text: `${pn(h.pid)}: ${pts(h.startedPoints)} in ${nm(side.rosterId)}'s starting lineup, ${h.startedWeeks} of ${pl(h.weeks, 'week')} started${tail}.`,
      });
    }

    // 4. What left the building. ALWAYS available; this is the line that
    //    keeps a low grade from looking arbitrary next to a good haul.
    if (side.gaveUpDetail && side.gaveUpDetail.length) {
      const g = side.gaveUpDetail[0];
      const share = g.total > 0 ? Math.round(100 * g.forReceiver / g.total) : 0;
      out.push({
        kind: 'gave-up',
        tone: 'bad',
        text: g.total > 0
          ? `${pn(g.pid)} scored ${pts(g.total)} after being traded away${share >= 80 ? `, nearly all of it for ${nm(g.to)}` : Math.round(g.forReceiver) === 0 ? ` — none of it for ${nm(g.to)}, who had already traded him again` : share <= 30 ? `, though only ${r0(g.forReceiver)} of it for ${nm(g.to)}` : ''}.`
          : `${pn(g.pid)} did next to nothing after being traded away — the one mercy here.`,
      });
    }

    // 5. Availability.
    if (side.lights && side.lights.availability === -1 && side.acquired.length && !side.neverAvailable) {
      const hurt = side.acquired.slice().sort((a, b) => (b.missed || 0) - (a.missed || 0))[0];
      if (hurt && hurt.missed > 0) {
        out.push({
          kind: 'availability',
          tone: 'bad',
          text: `${pn(hurt.pid)} missed ${hurt.missed} of the ${pl(hurt.weeks, 'week')} ${nm(side.rosterId)} owned him. The ledger doesn't accept doctor's notes.`,
        });
      }
    }

    // 6. Picks and FAAB, with the projection disclosed.
    if (side.picks && side.picks.length) {
      const p = side.picks[0];
      out.push({
        kind: 'picks',
        tone: 'flat',
        text: p.resolved
          ? `The ${p.season} ${ord(p.round)}-round pick in this deal became ${pn(p.pid)}.`
          : `A ${p.season} ${ord(p.round)}-round pick came along too. It's valued here off this league's own draft history, at a discount — a pick is a promise, not a player.`,
      });
    }
    if (side.faabIn && side.faabIn.length) {
      const f = side.faabIn[0];
      const pctN = Math.round(f.pct * 100);
      const pctTxt = `${pctN}% of a full FAAB budget`;
      const weight = pctN >= 25 ? `That's real money in a league where a good waiver pickup can be worth a starter's season.`
        : pctN >= 10 ? `Enough to win a waiver claim that matters.`
          : `Pocket change, but it's on the ledger.`;
      out.push({
        kind: 'faab',
        tone: 'flat',
        text: side.acquired.length
          ? `Plus ${pctTxt}. ${weight}`
          : `The only thing coming back was ${pctTxt}. ${weight} It never scores a point on its own.`,
      });
    }

    // Order the evidence to match the direction of the letter. A side graded
    // D or F that leads with two lines of good production reads as a broken
    // grader; what left the building has to come first for them. Winners lead
    // with what they got. Stable within each tone group.
    if (side.grade && /^[DF]/.test(side.grade)) {
      const rank = { bad: 0, flat: 1, good: 2 };
      out.sort((a, b) => (rank[a.tone] || 1) - (rank[b.tone] || 1));
    } else if (side.grade && /^[AB]/.test(side.grade)) {
      const rank = { good: 0, flat: 1, bad: 2 };
      out.sort((a, b) => (rank[a.tone] || 1) - (rank[b.tone] || 1));
    }

    // Playoff lines always land last, whatever the letter did to the order
    // above. The rating rows read Production, Availability, Playoff
    // production; the evidence should close on the playoffs the same way.
    // Stable within the rest, so the tone ordering survives.
    const isPlayoffLine = (e) => e.kind === 'playoff' || e.kind === 'playoff-absent';
    if (out.some(isPlayoffLine)) {
      const rest = out.filter((e) => !isPlayoffLine(e));
      const tail = out.filter(isPlayoffLine);
      out.length = 0;
      out.push(...rest, ...tail);
    }

    // 7. Guaranteed fallback. A graded side with nothing above still gets a
    //    line, because a bare letter under opaque grading is indefensible.
    if (!out.length) {
      if (side.acquired.length) {
        out.push({
          kind: 'fallback',
          tone: 'flat',
          text: `${nm(side.rosterId)} took on ${pl(side.acquired.length, 'player')} here and got ${pts(side.startedPoints)} of lineup production out of ${pl(side.ownedWeeks, 'roster-week')}.`,
        });
      } else {
        out.push({
          kind: 'fallback',
          tone: 'flat',
          text: `${nm(side.rosterId)} got no players in this deal — only picks or FAAB, and neither ever reaches a starting lineup.`,
        });
      }
    }

    return out;
  }

  /** One-line reason a side has no letter at all. */
  function ungradedNote(side, names, trade) {
    if (side.tradedBack) {
      return `Not graded — this deal was undone. Everything ${names.manager(side.rosterId)} received went straight back.`;
    }
    if (!side.tooBrief) return null;
    if (isFresh(trade)) {
      return `Not graded yet — this deal has ${pl(Math.max(0, LIVE - trade.week + 1), 'graded week')} behind it. A letter shows up after week ${trade.week + 1}.`;
    }
    return `Not graded — ${names.manager(side.rosterId)} held this haul for ${pl(side.windowWeeks, 'week')} before moving it again. There isn't enough season in that to judge.`;
  }

  // -------------------------------------------------------------- verdicts

  /** "137 points in 10 starts" — the unit of evidence a reader can check. */
  const starts = (d) => `${pts(d.startedPoints)} in ${pl(d.startedWeeks, 'start')}`;

  function verdictFor(trade, allTrades, names) {
    const F = tradeFacts(trade, allTrades, names);
    const nm = (rid) => names.manager(rid);
    const pn = (pid) => names.player(pid);
    const seed = trade.id;
    const W = F.winner, L = F.loser;

    const lines = [];

    // --- a deal that was undone -------------------------------------------
    if (trade.roundTrip) {
      const r = trade.roundTrip;
      const days = r.days === 0 ? 'the same day' : r.days === 1 ? 'the next day' : `${r.days} days later`;
      const movers = trade.sides.flatMap((s) => s.acquired.map((d) => pn(d.pid)));
      const who = movers.length <= 3 ? movers.join(', ').replace(/, ([^,]*)$/, ' and $1') : `${movers.length} players`;
      return pick([
        `Traded ${formatShort(trade.created)}, traded back ${days}. ${who} went out, thought about it, and came home. Nobody is graded on a change of heart.`,
        `This one lasted ${r.days === 0 ? 'less than a day' : pl(r.days, 'day')}. ${nm(trade.sides[0].rosterId)} and ${nm(trade.sides[1].rosterId)} swapped ${who}, then swapped them straight back. The ledger records it the way it records a returned sweater: no charge.`,
        `A round trip. Every player in this deal was back on his original roster within ${r.days === 0 ? 'the day' : pl(r.days, 'day')}, which makes this less a trade than a loan with second thoughts. No verdict, no ledger entry.`,
      ], seed + 'roundtrip');
    }

    // --- a deal nobody can be graded on -----------------------------------
    if (!F.allGraded && F.ungraded === trade.sides.length) {
      if (isFresh(trade)) {
        return pick([
          `Too fresh to judge. This deal ${trade.week > LIVE ? 'hasn’t had a final week of football yet' : `has one week of football behind it`}, and one week is a rumor, not a verdict. Check back after week ${trade.week + 1}.`,
          `The ink is still wet. One week isn’t enough to call it — the ledger opens on this one after week ${trade.week + 1}.`,
        ], seed + 'fresh');
      }
      return pick([
        `Everyone in this deal flipped what they got before it could do anything. There is no verdict here, only motion.`,
        `Undone by the participants faster than it could be judged. Filed without a grade.`,
      ], seed + 'nograde');
    }

    // --- lede ---------------------------------------------------------------
    if (!W.grade && L.grade) {
      const got = L.acquired[0];
      lines.push(pick([
        `Half a verdict. ${nm(W.rosterId)} re-traded this haul within the week, so their side goes unjudged. ${nm(L.rosterId)} held on — ${got ? `${pn(got.pid)} ${got.startedWeeks ? `gave them ${starts(got)}` : `never made their lineup in ${pl(got.weeks, 'week')}`}` : 'and had nothing to start'} — and that half gets a letter.`,
        `Only one side of this can be graded. ${nm(W.rosterId)} moved the return on again before it settled; ${nm(L.rosterId)} kept theirs, and ${got ? `${pn(got.pid)} ${got.startedWeeks ? `produced ${starts(got)}` : `sat for ${pl(got.weeks, 'week')}`}` : 'it produced nothing they could start'}.`,
      ], seed + 'halfgrade'));
    } else if (F.wasted && F.wasted.rosterId === W.rosterId) {
      const who = F.wasted.acquired[0];
      lines.push(pick([
        `${nm(W.rosterId)} won the exchange and then left ${pn(who.pid)} on the bench for ${pl(F.wasted.windowWeeks, 'week')}. You can win a trade and get nothing out of it. This is what that looks like.`,
        `On paper, ${nm(W.rosterId)} took this. In the lineup, ${pn(who.pid)} never appeared — ${pl(F.wasted.windowWeeks, 'week')} on the roster, zero starts. The grade follows the lineup, because that is where seasons are decided.`,
      ], seed + 'wasted'));
    } else if (F.bothWon && W.acquired.length && L.acquired.length) {
      const wb = W.acquired.reduce((a, b) => (b.startedPoints > a.startedPoints ? b : a));
      const lb = L.acquired.reduce((a, b) => (b.startedPoints > a.startedPoints ? b : a));
      lines.push(pick([
        `The rare trade with no victim. ${pn(wb.pid)} gave ${nm(W.rosterId)} ${starts(wb)}; ${pn(lb.pid)} gave ${nm(L.rosterId)} ${starts(lb)}. Both managers should be pleased with themselves. ${nm(W.rosterId)} slightly more so.`,
        `Both sides won this, which the ledger allows and the group chat never will. ${nm(W.rosterId)} got the better player in ${pn(wb.pid)} (${starts(wb)}); ${nm(L.rosterId)} got a real one in ${pn(lb.pid)} (${starts(lb)}). Good business, twice.`,
      ], seed + 'bothwon'));
    } else if (F.isClose && Math.abs(F.margin) < 10) {
      lines.push(pick([
        `A trade so even it belongs in a museum. ${abs1(F.margin)} points separated these two ${ROS()} — one garbage-time touchdown either way.`,
        `Both sides walked away whole. ${abs1(F.margin)} points of daylight across months of football is a rounding error with a trade number.`,
        `Officially, ${nm(W.rosterId)} won this by ${abs1(F.margin)} points. Unofficially, nobody won anything, and both managers get to keep saying they did.`,
      ], seed + 'even'));
    } else if (F.isBlowout && !F.winnerBest) {
      // Fleeced without a single player coming back: the winner's whole haul
      // was picks and/or FAAB. "Simply got the better player" would be false.
      const extras = [];
      const np = (W.picks || []).length;
      if (np) extras.push(np === 1 ? 'a draft pick' : `${NUM[np] || np} draft picks`);
      const faab = (W.faabIn || []).reduce((a, f) => a + (Number(f.amount) || 0), 0);
      if (faab) extras.push(`$${faab} of FAAB`);
      const haul = extras.length ? extras.join(' and ') : 'nothing anyone could start';
      lines.push(pick([
        `${nm(W.rosterId)} didn't take a single player out of this deal — just ${haul} — and still fleeced ${nm(L.rosterId)} by ${abs1(F.margin)} points of value. Sometimes the best move is letting the other side have the players.`,
        `No player came back to ${nm(W.rosterId)} here, only ${haul}. It was still a fleecing: what ${nm(L.rosterId)} took on was worth ${abs1(F.margin)} points less than what they gave up.`,
      ], seed + 'blowout-extras'));
    } else if (F.isBlowout) {
      // Three kinds of fleecing, and the sentence has to match the numbers:
      //   (a) the star simply buried the other side's whole return;
      //   (b) the other side got real production and STILL lost, because
      //       what they sent away scored more;
      //   (c) the other side's return scored below replacement level — the
      //       margin is what they took on, not what the winner got.
      const star = F.winnerBest;
      const loserGot = L.startedPoints;
      const loserGave = (L.gaveUpDetail || []).reduce((a, g) => a + g.total, 0);
      const mult = loserGot > 0 ? star.startedPoints / loserGot : Infinity;
      if (mult === Infinity || mult >= 3) {
        const vs = mult === Infinity
          ? ` ${nm(L.rosterId)}'s entire return never scored a point in a lineup.`
          : ` That is more than ${Math.floor(mult)} times what ${nm(L.rosterId)}'s entire return managed.`;
        lines.push(pick([
          `${pn(star.pid)} put ${starts(star)} for ${nm(W.rosterId)} after this deal.${vs} This wasn't a trade. It was a donation with paperwork.`,
          `In week ${trade.week} this probably felt defensible. Then ${pn(star.pid)} went for ${starts(star)} in ${nm(W.rosterId)}'s lineup, and it stopped being defensible at roughly the first kickoff.${vs}`,
          `${nm(W.rosterId)} walked off with ${pn(star.pid)} — ${starts(star)} — and never looked back.${vs} Larceny, stamped and notarized.`,
        ], seed + 'blowout'));
      } else if (loserGave > loserGot * 1.25) {
        const top = L.gaveUpDetail[0];
        const others = L.gaveUpDetail.length - 1;
        lines.push(pick([
          `${nm(L.rosterId)} got ${pts(loserGot)} out of this and still got fleeced, because what left was worth more: ${pn(top.pid)}${others ? ` and ${pl(others, 'other')}` : ''} scored ${pts(loserGave)} after the deal, most of it for ${nm(W.rosterId)}. Good players in, better players out.`,
          `The haul wasn't the problem — ${pts(loserGot)} of it reached ${nm(L.rosterId)}'s lineup. The price was. ${pn(top.pid)}${others ? ` and ${pl(others, 'other')}` : ''} scored ${pts(loserGave)} after being traded away.${F.threeTeam ? '' : ` ${nm(W.rosterId)} bought a season with a smaller one.`}`,
        ], seed + 'blowout-gave'));
      } else {
        const worst = L.acquired.length ? L.acquired.reduce((a, b) => (b.por < a.por ? b : a)) : null;
        lines.push(pick([
          `This fleecing is about what ${nm(L.rosterId)} took on. ${worst ? `${pn(worst.pid)} scored below what a waiver-wire pickup would have over ${pl(worst.weeks, 'week')}` : 'Their return scored below waiver-wire level'}, and a roster spot that scores below replacement is a hole, not a player. ${nm(W.rosterId)} got ${pn(star.pid)} (${starts(star)}) and a cleared bench.`,
          `${nm(W.rosterId)} took ${pn(star.pid)} (${starts(star)}) and handed back a problem: ${worst ? `${pn(worst.pid)} gave ${nm(L.rosterId)} less over ${pl(worst.weeks, 'week')} than the waiver wire would have` : 'a return that scored below waiver-wire level'}. The stamp is for the hole in the roster, not the size of the haul.`,
        ], seed + 'blowout-sub'));
      }
    } else if (F.injuryLoser && F.loserBest && !L.neverStarted) {
      const hurt = L.acquired.slice().sort((a, b) => (b.missed || 0) - (a.missed || 0))[0];
      lines.push(pick([
        `${nm(L.rosterId)}'s return spent more time in street clothes than in a huddle — ${pn(hurt.pid)} missed ${hurt.missed} of the ${pl(hurt.weeks, 'week')} they had him. You can't score points from the trainer's table, and the ledger doesn't accept doctor's notes.`,
        `The plan was fine. The players kept missing Sundays. ${pn(hurt.pid)} sat out ${hurt.missed} of ${nm(L.rosterId)}'s ${pl(hurt.weeks, 'week')} with him, and a trade for a player who isn't playing is just a trade for a roster spot.`,
      ], seed + 'injury'));
    } else if (F.bySubtraction) {
      const x = F.loserWorst;
      const how = x.startedWeeks === 0 && x.played >= 2
        ? (x.played < x.weeks
          ? `never left ${nm(L.rosterId)}'s bench in the ${pl(x.played, 'week')} he was healthy`
          : `never left ${nm(L.rosterId)}'s bench in ${pl(x.weeks, 'week')}`)
        : x.played === 0
          ? `never played a down for ${nm(L.rosterId)}`
          : `gave ${nm(L.rosterId)} less over ${pl(x.weeks, 'week')} than a waiver-wire pickup would have`;
      lines.push(pick([
        `${nm(W.rosterId)} won this by subtraction. What came back was ordinary; what left was the problem. ${pn(x.pid)} ${how}.`,
        `The win here is about what ${nm(W.rosterId)} unloaded, not what they got. ${pn(x.pid)} ${how}, and that roster spot was worth more empty.`,
      ], seed + 'subtract'));
    } else if (W.grade && /^A/.test(W.grade) && F.winnerBest) {
      const star = F.winnerBest;
      const gave = W.gaveUpDetail && W.gaveUpDetail[0];
      const cost = gave && gave.total > 0
        ? ` The price was ${pn(gave.pid)}, who scored ${pts(gave.total)} ${ROW()} — a fair sum, and not enough.`
        : '';
      lines.push(pick([
        `${nm(W.rosterId)} got the best player in this deal and used him. ${pn(star.pid)}: ${starts(star)} after the trade.${cost}`,
        `Not close. ${pn(star.pid)} went for ${starts(star)} in ${nm(W.rosterId)}'s lineup, and nothing that went back to ${nm(L.rosterId)} kept pace.${cost}`,
      ], seed + 'awin'));
    } else {
      const star = F.winnerBest;
      const detail = star && star.startedPoints > 0 ? ` ${pn(star.pid)} did most of the work: ${starts(star)}.` : '';
      lines.push(pick([
        `${nm(W.rosterId)} takes this one. Not a heist — a clean win that compounded a little every week.${detail}`,
        `No fireworks, just arithmetic. ${nm(W.rosterId)} ended up ahead by ${abs1(F.margin)} points of value, which is the kind of margin that decides a December matchup.${detail}`,
        `A perfectly legal trade in which ${nm(W.rosterId)} simply got the better player. It happens. It happened here.${detail}`,
      ], seed + 'std'));
    }

    // --- the green-but-lost insight ------------------------------------------
    if (F.greenButLost) {
      const g = F.greenButLost;
      const gBest = g.acquired.reduce((a, b) => (b.startedPoints > a.startedPoints ? b : a));
      const gave = g.gaveUpDetail && g.gaveUpDetail[0];
      if (gave && gBest.startedPoints > 0) {
        lines.push(
          `Here's the twist: ${nm(g.rosterId)} didn't get a bad player. ${pn(gBest.pid)} gave them ${starts(gBest)}. ` +
          `The problem is what left — ${pn(gave.pid)} scored ${pts(gave.total)} ${ROW()}. ` +
          `Good player in, better player out. That's how you lose a trade you didn't technically lose.`);
      }
    }

    // --- boomerang: a player from this deal went back the other way ----------
    if (F.boomerang) {
      const b = F.boomerang;
      const when = b.days === 0 ? 'the same day' : b.days === 1 ? 'the next day' : `${b.days} days later`;
      lines.push(pick([
        `${pn(b.pid)} got traded, thought about unpacking, and was shipped back ${when} in Trade ${b.laterIndex}.`,
        `Footnote: ${pn(b.pid)} was on the move again ${when}, back the way he came (Trade ${b.laterIndex}). That's not asset management, that's a lending library.`,
      ], seed + 'boom'));
    }

    // --- rentals ---------------------------------------------------------------
    if (F.rentals.length && !F.boomerang) {
      const r = F.rentals[0];
      if (r.startedWeeks > 0) {
        lines.push(`${pn(r.pid)} was here for one week, started once, scored ${pts(r.startedPoints)}, and was gone.`);
      } else {
        lines.push(pick([
          `Spare a thought for ${pn(r.pid)}, on the roster for ${r.weeks === 1 ? 'exactly one week' : 'no time at all'}. Blink and you owned him.`,
          `${pn(r.pid)}'s stay lasted ${r.weeks === 1 ? 'one week' : 'less than a week'} — long enough to make the group chat, not long enough to make a lineup.`,
        ], seed + 'rental'));
      }
    }

    // --- three-team note -------------------------------------------------------
    if (F.threeTeam && F.isBlowout) {
      const mids = trade.sides.slice(1, -1);
      lines.push(pick([
        `Three teams entered. ${mids.map((s) => nm(s.rosterId)).join(' and ')} ${mids.length > 1 ? 'were mostly witnesses' : 'was mostly a witness'} while ${nm(W.rosterId)} robbed ${nm(L.rosterId)}.`,
        `The rare three-way where the middle ${mids.length > 1 ? 'parties were' : 'party was'} just there to hold the door. ${nm(W.rosterId)} and ${nm(L.rosterId)} did the actual business.`,
      ], seed + '3t'));
    }

    // --- asset lineage note ----------------------------------------------------
    if (F.reTraded && !F.boomerang) {
      lines.push(`(${pn(F.reTraded.pid)} wasn't done moving — he turns up again in Trade ${F.reTraded.laterIndex}, and what he became is counted here.)`);
    }

    return lines.join(' ');
  }

  function formatShort(ms) {
    try {
      return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch (e) { return ''; }
  }

  /** Best player this roster GAVE UP in this trade. */
  function bestAgainst(trade, rosterId) {
    let best = null;
    for (const s of trade.sides) {
      if (s.rosterId === rosterId) continue;
      for (const d of s.acquired) {
        if (d.from !== rosterId) continue;
        if (!best || d.por > best.por) best = d;
      }
    }
    return best;
  }

  // ---------------------------------------------------------- stamp labels

  function stampFor(grade, isWinner, seed, fleeceRole) {
    if (fleeceRole === 'fleecer') return pick(['A CLEAN FLEECING', 'WOOL, TAKEN', 'SHEARS OUT'], seed + 'fl');
    if (fleeceRole === 'fleeced') return STRINGS.fleecedStamp;
    if (!grade) return 'NO VERDICT';
    if (/^A\+/.test(grade)) return pick(['HIGHWAY ROBBERY', 'A CLEAN GETAWAY', 'FLAWLESS HEIST'], seed + 's');
    if (/^A/.test(grade)) return pick(['BIG WINNER', 'WELL PLAYED', 'SHARP BUSINESS'], seed + 's');
    if (/^B/.test(grade)) return pick(['SOLID WORK', 'CAME OUT AHEAD'], seed + 's');
    if (/^C/.test(grade)) {
      return isWinner
        ? pick(['BY A WHISKER', 'EDGED IT', 'NARROWLY AHEAD'], seed + 's')
        : pick(['SECOND BEST', 'ON THE WRONG END', 'OUTTRADED'], seed + 's');
    }
    if (/^D/.test(grade)) return pick(['TOOK THE L', 'PAID RETAIL'], seed + 's');
    return pick(['ROBBED IN DAYLIGHT', 'DONATED'], seed + 's');
  }

  // --------------------------------------------------------- fleece stickers

  const FLEECE_GLYPH = { fleecer: '✂️', fleeced: '🐑' };
  const FLEECE_LABEL = { fleecer: 'Fleeced someone', fleeced: 'Got fleeced' };

  function fleeceSticker(role, entry, names) {
    const other = names.manager(entry.otherRosterId);
    return {
      glyph: FLEECE_GLYPH[role],
      label: FLEECE_LABEL[role],
      title: role === 'fleecer'
        ? `Fleeced ${other} in Trade ${entry.tradeIndex}.`
        : `Fleeced by ${other} in Trade ${entry.tradeIndex}.`,
    };
  }

  function fleeceCardSticker(role, trade, names) {
    const other = role === 'fleecer'
      ? names.manager(trade.fleece.fleeced)
      : names.manager(trade.fleece.fleecer);
    return {
      glyph: FLEECE_GLYPH[role],
      label: FLEECE_LABEL[role],
      title: role === 'fleecer'
        ? `Fleeced ${other} in Trade ${trade.index}.`
        : `Fleeced by ${other} in Trade ${trade.index}.`,
    };
  }

  // ------------------------------------------------ extras (FAAB + picks)

  /**
   * The non-player pieces of a deal, as plain sentences.
   *
   * v4: these now CARRY VALUE, so the disclaimer flips. Picks and FAAB feed
   * the exchange side of the grade; they can never feed the lineup side,
   * because you cannot start a draft pick.
   */
  function extrasList(trade, names) {
    const nm = (rid) => (rid === null || rid === undefined
      ? 'an unknown roster' : names.manager(rid));
    const parts = [];

    for (const f of trade.faab || []) {
      const amount = Number(f.amount);
      const pct = f.pct ? ` (${Math.round(f.pct * 100)}% of a full budget)` : '';
      parts.push(`$${isFinite(amount) ? amount : f.amount} of FAAB${pct} from ${nm(f.sender)} to ${nm(f.receiver)}`);
    }

    for (const p of trade.picks || []) {
      const sender = (p.from === null || p.from === undefined) ? p.original : p.from;
      const round = p.round ? `${ord(p.round)}-round` : 'draft';
      const year = p.season ? `${p.season} ` : '';
      let line = `a ${year}${round} pick from ${nm(sender)} to ${nm(p.to)}`;
      if (p.original !== null && p.original !== undefined && p.original !== sender) {
        line += ` (originally ${nm(p.original)}’s)`;
      }
      if (p.resolved && p.pid) line += ` — which became ${names.player(p.pid)}`;
      else line += ' — valued from this league’s own draft history, at a discount';
      parts.push(line);
    }

    for (const r of trade.released || []) {
      parts.push(`${names.player(r.pid)}, released to free agency by ${nm(r.from)}`);
    }

    return parts;
  }

  // -------------------------------------------------- decision-time context

  function formNote(spot, names) {
    if (!spot) return null;
    const pn = names.player(spot.pid);
    const nm = names.manager(spot.by);
    const g = (n) => `${n} game${n === 1 ? '' : 's'}`;
    const up = spot.fppgAfter > spot.fppgBefore;
    return `At the time of the deal, ${pn} was averaging ${spot.fppgBefore.toFixed(1)} points a game in this league's scoring (${g(spot.gamesBefore)}). In the ${g(spot.gamesAfter)} he played for ${nm} afterward: ${spot.fppgAfter.toFixed(1)}. ${up ? 'The buyer saw something.' : 'The seller knew something.'}`;
  }

  // ------------------------------------------------------------ season copy

  function seasonCopy(analysis, names) {
    const nm = (rid) => names.manager(rid);
    const lb = analysis.leaderboard;
    const trades = analysis.trades;
    if (!lb.length) return { intro: '', notes: [] };

    const perRoster = {};
    for (const t of trades) {
      if (t.roundTrip) continue;
      for (const s of t.sides) {
        if (!perRoster[s.rosterId]) perRoster[s.rosterId] = { n: 0, losses: 0, wins: 0 };
        perRoster[s.rosterId].n++;
        if (s.net < 0) perRoster[s.rosterId].losses++;
        if (s.net > 0) perRoster[s.rosterId].wins++;
      }
    }

    const top = lb[0];
    const bottom = lb[lb.length - 1];
    // Same basis as the leaderboard (direct, unchained), so the intro's
    // number and the ledger add up to the same thing.
    const totalMoved = trades.reduce((a, t) => a + t.sides.reduce((b, s) => b + Math.max(0, s.netDirect || 0), 0), 0);
    const seed = analysis.meta.leagueId;

    const intro = pick([
      `${trades.length === 1 ? 'One trade was' : trades.length + ' trades were'} made in this league, and ${r0(totalMoved)} points of value changed hands. Here is who was on the right side of history.`,
      `The season is over, which means none of this is an opinion anymore. ${trades.length === 1 ? 'One trade' : trades.length + ' trades'}, ${r0(totalMoved)} points of value moved, and a ledger that doesn't care how the deal felt at the time.`,
    ], seed + 'intro');
    const introLive = pick([
      `${trades.length === 1 ? 'One trade' : trades.length + ' trades'} through week ${LIVE}, ${r0(totalMoved)} points of value moved, and the season isn't done embarrassing anyone yet. Here's where the ledger stands today.`,
      `Through week ${LIVE}, ${trades.length === 1 ? 'one trade has' : trades.length + ' trades have'} moved ${r0(totalMoved)} points of value so far, and the ledger already has opinions.`,
    ], seed + 'introLive');

    const notes = [];
    if (bottom.net < 0) {
      const b = perRoster[bottom.rosterId];
      if (b && b.n >= 3 && b.wins === 0) {
        notes.push(`${nm(bottom.rosterId)} made ${b.n} trades and lost value on ${b.losses === b.n ? 'all ' + b.n : b.losses + ' of them'}. That's not variance. That's a business model.`);
      } else if (b && b.n >= 2) {
        notes.push(`${nm(bottom.rosterId)} finished ${r0(Math.abs(bottom.net))} points of trade value in the red across ${b.n} deals — the league's most reliable source of liquidity.`);
      } else {
        notes.push(`${nm(bottom.rosterId)} made one trade ${ALL()} and it cost them ${r0(Math.abs(bottom.net))} points of value. Sometimes the first one is the lesson.`);
      }
    }
    if (top.net > 0) {
      const t = perRoster[top.rosterId];
      notes.push(`${nm(top.rosterId)} banked ${r0(top.net)} points of trade value${t && t.n > 1 ? ` across ${t.n} deals` : ' on a single deal'}${t && t.n > 1 && t.losses === 0 ? ' without losing one' : ''}. The only sensible response is to answer their texts more carefully ${LIVE ? 'for the rest of the season' : 'next year'}.`);
    }

    // Never-started roll-up: a v4-only observation, and a good one.
    const wasted = [];
    for (const t of trades) {
      for (const s of t.sides) if (s.neverStarted) wasted.push({ rid: s.rosterId, idx: t.index });
    }
    if (wasted.length) {
      notes.push(wasted.length === 1
        ? `${nm(wasted[0].rid)} traded for a player in Trade ${wasted[0].idx} and then never started him. The asset was real; the benefit was theoretical.`
        : `${NUM_CAP[wasted.length] || wasted.length} times this season a manager traded for a player and never once put him in a lineup. Making the trade is half the job.`);
    }

    // Fleecings. v4.0 reported the TOP fleecer's count as the league total
    // ("one clean fleecing" in a season with three), so this now counts every
    // fleecing in the league and names everyone holding shears.
    const fleecers = lb.filter((r) => r.fleecings && r.fleecings.length)
      .sort((a, b) => b.fleecings.length - a.fleecings.length || a.rosterId - b.rosterId);
    const totalFleecings = fleecers.reduce((a, r) => a + r.fleecings.length, 0);
    if (totalFleecings) {
      const tradeList = (r) => r.fleecings.map((f) => `Trade ${f.tradeIndex}`).join(', ');
      const who = fleecers.map((r) => `${nm(r.rosterId)} (${tradeList(r)})`);
      const joined = who.length <= 2 ? who.join(' and ')
        : `${who.slice(0, -1).join(', ')}, and ${who[who.length - 1]}`;
      const topF = fleecers[0];
      const repeat = topF.fleecings.length > 1;
      const victims = {};
      for (const r of lb) if (r.fleecedIn && r.fleecedIn.length > 1) victims[r.rosterId] = r.fleecedIn.length;
      const repeatVictim = Object.keys(victims).map(Number).sort((a, b) => victims[b] - victims[a])[0];
      let line;
      if (totalFleecings === 1) {
        line = `One clean fleecing was recorded ${ALL()}, and ${nm(topF.rosterId)} committed it (${tradeList(topF)}). The shears are next to their name.`;
      } else if (fleecers.length === 1) {
        line = `${nm(topF.rosterId)} committed all ${NUM[totalFleecings] || totalFleecings} of this season's fleecings (${tradeList(topF)}) — trades where one side ran off with the assets and the other never recovered. That's a pattern, not a coincidence.`;
      } else {
        line = `${NUM_CAP[totalFleecings] || totalFleecings} clean fleecings were recorded this season — by ${joined}. The shears are next to their names.`;
        if (repeat) line += ` ${nm(topF.rosterId)} did it ${topF.fleecings.length === 2 ? 'twice' : topF.fleecings.length + ' times'}, which stops being luck.`;
      }
      if (repeatVictim !== undefined) {
        line += ` ${nm(repeatVictim)} was on the wrong end ${victims[repeatVictim] === 2 ? 'twice' : victims[repeatVictim] + ' times'}. The sheep are next to their name.`;
      }
      notes.push(line);
    }

    const roundTrips = trades.filter((t) => t.roundTrip);
    if (roundTrips.length) {
      const rt = roundTrips[0];
      notes.push(roundTrips.length === 1
        ? `Trade ${rt.index} was undone ${rt.roundTrip.days <= 1 ? 'within a day' : `${rt.roundTrip.days} days later`} — every player went straight back. It's on the books as a round trip and counts for nothing, which is roughly what it accomplished.`
        : `${NUM_CAP[roundTrips.length] || roundTrips.length} trades were undone within days, every player sent straight back. They're on the books as round trips and count for nothing.`);
    }

    // Managers with no trades, named. (The renderer used to add a separate
    // "never traded" line under this; one sentence is enough.)
    const rosterIds = (analysis.timeline && analysis.timeline.rosterIds) || [];
    const satOut = rosterIds.filter((rid) => !perRoster[rid]).map(nm);
    if (satOut.length) {
      const list = satOut.length <= 2 ? satOut.join(' and ')
        : `${satOut.slice(0, -1).join(', ')}, and ${satOut[satOut.length - 1]}`;
      notes.push(satOut.length === 1
        ? `${list} watched all of this and never made a trade. History will record them as either the wisest person in the league or the one who muted the group chat.`
        : `${list} never made a trade ${ALL()}. The ledger has nothing on them, which is either discipline or a muted group chat.`);
    }
    return { intro: LIVE ? introLive : intro, notes };
  }

  // ----------------------------------------------------------- fixed copy

  const STRINGS = {
    tagline: 'Every trade. Graded in hindsight. No appeals.',
    inputLabel: 'Sleeper username or league ID',
    inputPlaceholder: 'Sleeper username or league ID',
    inputHint: 'Your Sleeper username works. So does a league ID or a league link from sleeper.com.',
    go: 'Run the report',
    exampleLead: 'Just looking?',
    exampleLink: 'See a real league’s season',

    // Season picker.
    seasonLabel: 'Season',
    seasonHint: 'A season in progress is graded through its last completed week.',
    seasonLive: (s, w) => `${s} (live · thru wk ${w})`,
    seasonInProgress: (s) => `${s} (in progress)`,
    seasonNotPlayed: (s) => `${s} (not played yet)`,

    // Empty states. v3 rendered all three of these as a blank page.
    emptyNoGames: (season) =>
      `The ${season} season hasn’t been played yet — there are no scores to grade trades against. Pick an earlier season above.`,
    emptyTooEarly: (week) =>
      `Only ${pl(week, 'week')} of football has been played. Come back once there’s a season to judge.`,
    emptyNoTrades: (n) =>
      `${n} managers, a whole season, and not one completed trade. There is nothing here to grade — which is its own kind of verdict.`,

    ratingsExplainer: 'Each side is graded on two things: what it got against what it gave up, and how much of what it got actually made the starting lineup. A side can land a good player and still lose the trade.',
    playoffDash: 'Not held into the playoffs — no playoff verdict to give.',
    playoffNaHeld: 'not held into playoffs',
    playoffNaMissed: 'missed the playoffs',
    playoffNaFuture: 'playoffs not played yet',
    methodologyTitle: 'How the grades work',
    methodologyBody: [
      'Two things decide a grade. The first is the exchange: what the players, picks and FAAB you received went on to produce, measured against what a freely available replacement would have given you, and including whatever you later flipped them for. That side of the ledger is zero-sum — one team’s gain is exactly the other’s loss.',
      'The second is what you actually did with it: points your acquisitions scored while in your starting lineup, per week you owned them. This half is not zero-sum. Both teams can win a trade, and a manager who never starts the player he traded for cannot.',
      `Playoff weeks count for ${PLAYOFF_PCT}% more. Draft picks are valued from this league’s own draft history and discounted, because a pick is a coin flip and a player is not. FAAB is priced as a share of a full budget.`,
      'A side that moved its haul on again within a week is not graded — there isn’t enough season in it to judge. A trade that was undone within days, every player sent straight back, is shown once as a round trip and counts for nothing.',
    ],
    inProgress: (week, partial) => `Season in progress — verdicts cover weeks 1–${week}${partial ? ` (week ${partial} counts once its games are final)` : ''} and are subject to further embarrassment.`,
    roundTripStamp: 'ROUND TRIP',
    countsFromWeek: (w) => `made after week ${w - 1}’s games — counts from week ${w}`,

    // Sharing one card.
    shareBtn: 'Share',
    copyLinkBtn: 'Copy link',
    copiedBtn: 'Link copied',
    shareTitle: 'Send this trade to someone',
    copyFallbackPrompt: 'Copy this link:',
    roundTripMeta: (days) => (days === 0 ? 'undone the same day' : days === 1 ? 'undone the next day' : `undone ${days} days later`),

    // The big red stamp on the fleeced side of a trade card.
    fleecedStamp: 'FLEECED',
    ungradedStamp: 'NO VERDICT',

    extrasKicker: 'Also in this deal',
    gaveUpKicker: 'Out the door',
    gotKicker: 'Came back',

    // Disposition tags. Only the exceptions are tagged; still-held is silent.
    dispFlipped: 'flipped wk',
    dispCut: 'cut wk',
    get dispLegend() {
      return LIVE ? `No tag means he’s still on the roster as of week ${LIVE}.`
        : 'No tag means he was still on the roster at the end of the season.';
    },

    fleeceLegend: 'Shears: fleeced someone. Sheep: got fleeced. Badges appear in the week the deal went through. A fleecing is a trade where one side ran away with the assets and the letters agree.',

    timelapseKicker: 'The Season, Replayed',
    timelapseTitle: 'Living Ledger',
    timelapseWeek: (w) => (w === 0 ? 'Kickoff' : `Week ${w}`),
    timelapsePlayoffWeek: (w) => `Week ${w} · Playoffs`,
    timelapseReplay: 'Replay',
    timelapsePause: 'Pause',
    timelapsePlay: 'Play',
    get timelapseSkip() { return LIVE ? `Skip to week ${LIVE}` : 'Skip to final'; },
    timelapseScrub: 'Drag to any week',
    timelapseUnit: 'standings by record, then by playoff finish once the bracket starts · bars show trade value gained or lost to date',

    championTitle: 'League champion',

    zeroTrades: [
      (n) => `${n} managers spent an entire season looking at each other's rosters and said: no thanks. Zero trades. This league has the risk appetite of a savings account.`,
      (n) => `Not one trade ${ALL()}. ${n} managers, dozens of injuries, at least one 1–4 start — and everyone just… held. The ledger is empty. The group chat must be, too.`,
    ],
    errNotFound: (id) => `Sleeper has no league, user or draft with ID ${id}. Double-check the number, or just type your Sleeper username instead.`,
    errInvite: 'That’s a Sleeper invite link. It doesn’t carry the league ID, so it’s a dead end here. Type your Sleeper username instead and pick the league from the list.',
    errOtherSite: (site) => `That’s ${/^[AEFIMNOS]/.test(site) ? 'an' : 'a'} ${site} link. The Fleece Report only reads Sleeper leagues for now, so your ${site} league’s crimes go unpunished. For now.`,
    errShortNumber: (n) => `${n} is too short to be a Sleeper league ID — those run 18 or 19 digits. If it’s from ESPN or Yahoo, we only read Sleeper leagues for now. Otherwise, type your Sleeper username.`,
    errSport: (sport) => `That’s a Sleeper ${String(sport).toUpperCase()} league. The Fleece Report only grades football trades. Paste an NFL league, or type your username and pick one.`,

    // v5.3: browser-tab / share-sheet title once a report is on screen.
    docTitle: (name, season) => `${name} ${season}: every trade, graded — The Fleece Report`,

    // v5.2: first-visit panel, shown before any report is on screen.
    welcomeKicker: 'How it works',
    welcomeSteps: [
      ['Type your Sleeper username.', 'Or paste a league ID or a league link from sleeper.com. Sleeper leagues only, for now.'],
      ['We pull every trade.', 'Straight from Sleeper’s public league data. No login, nothing saved. Takes about 10 seconds the first time, quicker after.'],
      ['Every trade gets a letter.', 'Who won, who got fleeced, and the player who settled it. Mid-season, grades run through the last finished week and can still move.'],
    ],
    findTitle: 'Where do I find my username or league ID?',
    findSteps: [
      ['Username', 'Your Sleeper username, the one on your profile. Not your team name.'],
      ['League link', 'On a computer, open sleeper.com, go to your league and copy the address bar. It looks like sleeper.com/leagues/1389755258460176384/matchup. Paste the whole thing; we’ll find the number.'],
      ['Invite links won’t work', 'Links that look like sleeper.com/i/… don’t contain the league ID. Use your username instead.'],
    ],
    errNoUser: (name) => `Sleeper has never heard of “${name}”. Usernames are the handle on your Sleeper profile, not your display name or team name. Or paste a league ID instead.`,
    errNoLeagues: (name, season) => `${name} isn’t in any ${season} NFL leagues on Sleeper. Paste a league ID instead — it’s the long number in the league’s link on sleeper.com.`,
    errBadInput: 'That’s not a Sleeper username or league ID. Usernames are letters, numbers and underscores (no spaces); league IDs are a long number, like 1389755258460176384.',
    pickKicker: 'Pick a league',
    // v5.6: shown above a report opened from a username's league list.
    backToLeagues: (name) => `← Back to ${name}’s leagues`,
    pickTitle: (name) => `${name}’s leagues`,
    pickNote: (n, season) => `Found ${n} leagues for the ${season} season. Pick one to grade its trades.`,
    pickMeta: (l) => [
      `${l.teams} teams`,
      l.status === 'complete' || l.over ? 'final'
        : l.live && l.finalWeeks >= 1 ? `live · thru wk ${Math.min(l.finalWeeks, 18)}`
          : 'not started',
    ].join(' · '),
    errNetwork: 'Couldn’t reach Sleeper. Check your connection and try again — the ledger will wait.',
    loadingBlurbs: [
      'Reading the fine print…',
      'Subpoenaing the transaction log…',
      'Checking who actually played…',
      'Checking who actually started…',
      'Weighing the evidence…',
      'Consulting the record book…',
    ],
  };

  function zeroTradesLine(numTeams, seed) {
    return pick(STRINGS.zeroTrades, seed)(numTeams);
  }

  const api = {
    verdictFor, seasonCopy, stampFor, zeroTradesLine, STRINGS, tradeFacts,
    fleeceSticker, fleeceCardSticker, extrasList, formNote, ord,
    evidenceFor, ungradedNote, verdictWord, VERDICTS, setSeasonState,
  };
  global.SleeperCopy = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
