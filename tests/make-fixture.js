/* Refresh a render fixture from the live Sleeper API.
   node tests/make-fixture.js <leagueId> <outName.json>
   e.g. node tests/make-fixture.js 1389755258460176384 cams-2026-live.json */
const path = require('path'), fs = require('fs');
const SITE = path.join(__dirname, '..', 'site') + '/';
const F = require(SITE + 'fetch.js'), S = require(SITE + 'scoring.js');
const [id, name] = process.argv.slice(2);
if (!id || !name) { console.error('usage: node tests/make-fixture.js <leagueId> <out.json>'); process.exit(2); }
(async () => {
  const dataset = await F.loadLeague(id, () => {});
  const analysis = S.analyze(dataset);
  // Trim the two big per-player maps to players this league's trades touch.
  const keep = new Set();
  for (const t of analysis.trades) for (const s of t.sides) {
    for (const d of s.acquired) keep.add(String(d.pid));
    for (const g of (s.gaveUpDetail || [])) keep.add(String(g.pid));
  }
  const trim = (o) => { const r = {}; for (const k of keep) if (o[k]) r[k] = o[k]; return r; };
  const slim = Object.assign({}, dataset, { pts: trim(dataset.pts), played: trim(dataset.played) });
  const out = path.join(__dirname, 'fixtures', name);
  fs.writeFileSync(out, JSON.stringify({ dataset: slim, analysis }));
  console.log('wrote', out, (fs.statSync(out).size / 1048576).toFixed(2), 'MB · trades:', analysis.trades.length);
})().catch(e => { console.error(e); process.exit(1); });
