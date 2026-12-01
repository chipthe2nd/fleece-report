/* v5.1: season-chain and username lookups, live against Sleeper.
   - last year's ID must find this year's league (forward walk)
   - the live ID must still find last year's (backward walk, unchanged)
   - a username resolves to that user's leagues; a bogus one says so */
const path = require('path');
const F = require(path.join(__dirname, '..', 'site', 'fetch.js'));
const CAMS_2024 = '1127403939793731584', CAMS_2025 = '1256669489072721920', CAMS_2026 = '1389755258460176384';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) fails++; };
(async () => {
  const state = await (await fetch('https://api.sleeper.app/v1/state/nfl')).json();
  const newest = F.newestSeason(state);
  for (const id of [CAMS_2024, CAMS_2025, CAMS_2026]) {
    const chain = await F.loadSeasonChain(id);
    const seasons = chain.map((c) => c.season);
    ok(seasons.includes('2026') && seasons.includes('2025') && seasons.includes('2024'),
      `chain from ${id} covers 2024–2026 (${seasons.join(',')})`);
    ok(new Set(chain.map((c) => c.leagueId)).size === chain.length, `chain from ${id} has no duplicates`);
    ok(seasons.join() === seasons.slice().sort().reverse().join(), `chain from ${id} is newest-first`);
    if (newest === '2026') ok(chain[0].leagueId === CAMS_2026, `chain from ${id} leads with Cam’s 2026`);
  }
  const u = await F.findUserLeagues('chipbloch');
  ok(u.season !== '2026' || u.leagues.some((l) => l.leagueId === CAMS_2026), `chipbloch → ${u.leagues.length} ${u.season} leagues incl. Cam’s 2026`);
  let kind = null;
  try { await F.findUserLeagues('zz-no-such-sleeper-user-9137'); } catch (e) { kind = e.kind; }
  ok(kind === 'nouser', 'unknown username → nouser');
  // v5.2: numbers that aren't leagues
  const asUser = await F.identifyId('1131244029334876160');
  ok(asUser && asUser.kind === 'user' && asUser.username === 'chipbloch', 'user ID → chipbloch');
  const asDraft = await F.identifyId('1389755258460176385');
  ok(asDraft && asDraft.kind === 'draft' && asDraft.leagueId === CAMS_2026, 'draft ID → Cam’s 2026 league');
  ok((await F.identifyId('1000000000000000001')) === null, 'unknown number → null');
  // v5.6: the renewed league is still found when the first 4 managers
  // asked (commissioner first) aren't in it any more.
  {
    const realFetch = global.fetch;
    const users = await (await realFetch(`https://api.sleeper.app/v1/league/${CAMS_2025}/users`)).json();
    users.sort((a, b) => (b.is_owner ? 1 : 0) - (a.is_owner ? 1 : 0));
    const gone = new Set(users.slice(0, 4).map((u) => u.user_id));
    const asked = new Set();
    global.fetch = async (url) => {
      const m = String(url).match(/\/user\/(\d+)\/leagues\/nfl\/2026$/);
      if (m) { asked.add(m[1]); if (gone.has(m[1])) return { ok: true, status: 200, json: async () => [] }; }
      return realFetch(url);
    };
    delete require.cache[require.resolve(path.join(__dirname, '..', 'site', 'fetch.js'))];
    const F2 = require(path.join(__dirname, '..', 'site', 'fetch.js'));
    try {
      const chain = await F2.loadSeasonChain(CAMS_2025);
      ok(chain[0].leagueId === CAMS_2026, `first 4 managers gone → Cam’s 2026 still found (asked ${asked.size} managers)`);
    } finally { global.fetch = realFetch; }
  }
  console.log(fails ? `\nseason lookups: ${fails} FAIL` : '\nseason lookups: PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERR', e); process.exit(1); });
