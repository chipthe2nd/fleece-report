/* Regression + oracle test.
   BASE_DIR = the last committed site/ (baseline, untouched)
   HEAD_DIR = the working-tree site/ (your change)
   Run via tests/check.sh, which sets both. */
const path = require('path');
const P8 = path.resolve(process.env.BASE_DIR || path.join(__dirname, '..', 'site')) + '/';
const P9 = path.resolve(process.env.HEAD_DIR || path.join(__dirname, '..', 'site')) + '/';
const F8 = require(P8 + 'fetch.js'), S8 = require(P8 + 'scoring.js');
const F9 = require(P9 + 'fetch.js'), S9 = require(P9 + 'scoring.js');

const LEAGUES = [
  ['Cam’s 2025', '1256669489072721920'],
  ['Cam’s 2024', '1127403939793731584'],
  ['Cheeseheads 2025', '1248706666661167104'],
  ['Hood League 2025', '1253407712264323072'],
];

// side fingerprint: everything the grade is made of
const fp = (t, s) => [t.index, s.rosterId, s.grade, s.gradeUncapped,
  s.tradeValueScore, s.realizedValueScore,
  (s.composite == null ? 'n' : s.composite.toFixed(9)),
  s.net.toFixed(9), s.netDirect.toFixed(9),
  s.fleece || '-', s.tooBrief, s.neverStarted].join('|');

async function rawTx(leagueId, season) {
  const out = [];
  for (let w = 0; w <= 17; w++) {
    const r = await fetch(`https://api.sleeper.app/v1/league/${leagueId}/transactions/${w}`);
    if (!r.ok) continue;
    const arr = await r.json();
    // API rows carry no week field, and a move made after that week's games
    // belongs to the NEXT week — same rule the scoring window uses, so the
    // tag can't disagree with the points printed beside it.
    for (const tx of arr) if (tx.status === 'complete' &&
      ['trade', 'waiver', 'free_agent'].includes(tx.type)) {
      out.push(Object.assign({}, tx, { week: F9.effectiveWeek(w, tx.created, season) }));
    }
  }
  out.sort((a, b) => a.created - b.created);
  return out;
}

/* Independent oracle: walk the raw transaction log for (pid, roster) and take
   the LAST event. Ends on an add -> still there. Ends on a drop -> that drop's
   type and week. Uses none of buildOwnership's code. */
function oracle(txs, pid, roster, afterCreated) {
  let last = null;
  for (const tx of txs) {
    if (tx.created < afterCreated) continue;
    if (tx.drops && tx.drops[pid] === roster) last = { kind: 'drop', tx };
    if (tx.adds && tx.adds[pid] === roster) last = { kind: 'add', tx };
  }
  if (!last || last.kind === 'add') return { kind: 'held', week: null };
  return {
    kind: last.tx.type === 'trade' ? 'traded' : 'dropped',
    week: last.tx.week,
  };
}

(async () => {
  let gradeDiffs = 0, zeroSumFails = 0, oracleFails = 0, checked = 0;
  const tally = { held: 0, traded: 0, dropped: 0, missing: 0 };
  const examples = [];

  for (const [name, id] of LEAGUES) {
    const [ds8, ds9] = await Promise.all([
      // Pin the exact season: since v5.1 an old ID defaults to the live
      // season, and these are finished-season golden sets.
      F8.loadLeague(id, () => {}, { season: id }), F9.loadLeague(id, () => {}, { season: id }),
    ]);
    const a8 = S8.analyze(ds8), a9 = S9.analyze(ds9);
    const txs = await rawTx(ds9.meta.leagueId, ds9.meta.season);

    // ---- 1. golden set: grades must be byte-identical
    const v8 = [], v9 = [];
    for (const t of a8.trades) for (const s of t.sides) v8.push(fp(t, s));
    for (const t of a9.trades) for (const s of t.sides) v9.push(fp(t, s));
    let diffs = 0;
    for (let i = 0; i < Math.max(v8.length, v9.length); i++) {
      if (v8[i] !== v9[i]) { diffs++; if (diffs <= 3) console.log('   DIFF\n     base ' + v8[i] + '\n     head ' + v9[i]); }
    }
    gradeDiffs += diffs;

    // ---- 2. zero-sum
    let worst = 0;
    for (const t of a9.trades) {
      const sum = Math.abs(t.sides.reduce((a, s) => a + s.netDirect, 0));
      if (sum > worst) worst = sum;
      if (sum > 1e-9) zeroSumFails++;
    }

    // ---- 3. disposition vs independent oracle
    let lf = 0;
    for (const t of a9.trades) {
      for (const s of t.sides) {
        for (const d of s.acquired) {
          checked++;
          const got = d.disposition;
          if (!got) { tally.missing++; continue; }
          tally[got.kind] = (tally[got.kind] || 0) + 1;
          const want = oracle(txs, String(d.pid), s.rosterId, t.created);
          const ok = got.kind === want.kind &&
            (got.kind === 'held' || got.week === want.week);
          if (!ok) {
            oracleFails++; lf++;
            if (lf <= 4) console.log(`   ORACLE MISMATCH ${name} tr${t.index} r${s.rosterId} ` +
              `${ds9.playerNames[d.pid] || d.pid}: app=${JSON.stringify(got)} raw=${JSON.stringify(want)}`);
          } else if (got.kind !== 'held' && examples.length < 12) {
            examples.push(`${name} tr${t.index} · ${ds9.playerNames[d.pid] || d.pid} → ` +
              `${got.kind} wk ${got.week} (${Math.round(d.startedPoints)} pts started, ${d.weeks} wk held)`);
          }
        }
      }
    }
    console.log(`${name.padEnd(18)} trades=${String(a9.trades.length).padStart(2)}  ` +
      `gradeDiffs=${diffs}  maxZeroSumErr=${worst.toExponential(1)}  oracleMismatch=${lf}`);
  }

  console.log('\n--- disposition tags ---');
  console.log(`held ${tally.held} · traded ${tally.traded} · dropped ${tally.dropped} · no tag ${tally.missing}  (of ${checked} acquired players)`);
  console.log('\n--- sample tags ---');
  for (const e of examples) console.log('  ' + e);

  console.log('\n=== SUMMARY ===');
  console.log('grade vector changes :', gradeDiffs, gradeDiffs === 0 ? 'PASS (baseline grades preserved exactly)' : 'FAIL');
  console.log('zero-sum violations  :', zeroSumFails, zeroSumFails === 0 ? 'PASS' : 'FAIL');
  console.log('oracle mismatches    :', oracleFails, oracleFails === 0 ? 'PASS' : 'FAIL');
  process.exit(gradeDiffs || zeroSumFails || oracleFails ? 1 : 0);
})().catch((e) => { console.error('ERR', e); process.exit(1); });
