/* v5.5 — end-of-season switch-over simulation.
   node tests/switchover.js          (needs network to api.sleeper.app)

   The 2026 season can't be fast-forwarded, so this replays Cam's League 2025
   (same league, same settings, title game week 17) as if it were live, with
   the clock and Sleeper's league status rewound:

     A  Sun of week 17      title game being played  → must still read LIVE, thru wk 16
     B  Tue after week 17   bracket decided, Sleeper still says post_season and
                            still carries LAST year's champion in metadata
                                                     → must read exactly like the finished season
     C  Tue after week 17   same, but Sleeper hasn't recorded the title winner yet
                            → reads finished, crowns nobody (never the wrong team)
     D  control: the real, complete 2025 season

   Checks grades (identical across B/C/D), champion, picker labels, and every
   word of the rendered page (headless Chromium, if Playwright is installed). */
const path = require('path');
const SITE = path.join(__dirname, '..', 'site') + '/';
const LEAGUE = '1256669489072721920';        // Cam's 2025
const PREV_CHAMP = '4';                      // Cam's 2024 champion (stale metadata)
const realFetch = global.fetch;
const realNow = Date.now;
const cache = new Map();

async function cachedFetch(url) {
  if (!cache.has(url)) {
    const r = await realFetch(url);
    cache.set(url, { status: r.status, ok: r.ok, body: r.ok ? await r.text() : '' });
  }
  return cache.get(url);
}
const resp = (c, body) => ({ status: c.status, ok: c.ok, json: async () => JSON.parse(body) });

function fresh() {
  for (const m of ['fetch.js', 'scoring.js', 'copy.js']) delete require.cache[require.resolve(SITE + m)];
  return { F: require(SITE + 'fetch.js'), S: require(SITE + 'scoring.js') };
}

// kickoff Thu Sep 4 2025; week N's games are final at Tue 09:00 UTC, kickoff + 5d9h + (N-1)w
const KICK = Date.UTC(2025, 8, 4);
const finalAt = (wk) => KICK + 5 * 86400000 + 9 * 3600000 + (wk - 1) * 7 * 86400000;

const SCEN = {
  A: { now: finalAt(16) + 4 * 86400000, live: true, bracketWinner: false },   // Sat/Sun of week 17
  B: { now: finalAt(17) + 3600000, live: true, bracketWinner: true },
  C: { now: finalAt(17) + 3600000, live: true, bracketWinner: false },
  D: { now: null, live: false, bracketWinner: true },
};

async function run(key) {
  const sc = SCEN[key];
  global.fetch = async (url) => {
    const c = await cachedFetch(url);
    if (!c.ok) return resp(c, c.body);
    let body = c.body;
    if (/\/state\/nfl$/.test(url)) {
      // Rewind Sleeper's clock to the 2025 season so the chain walk doesn't
      // find 2026 and treat it as the live season.
      body = JSON.stringify({ season: '2025', league_season: '2025', league_create_season: '2025', previous_season: '2024', week: 17, season_type: 'regular' });
    } else if (/\/league\/\d+$/.test(url)) {
      const lg = JSON.parse(body);
      if (lg.season === '2025' && sc.live) {
        lg.status = 'post_season';
        lg.metadata = Object.assign({}, lg.metadata, { latest_league_winner_roster_id: PREV_CHAMP });
      }
      body = JSON.stringify(lg);
    } else if (/\/winners_bracket$/.test(url) && url.includes(LEAGUE) && !sc.bracketWinner && sc.live) {
      const br = JSON.parse(body).map((m) => (m.r === 3 ? Object.assign({}, m, { w: null, l: null }) : m));
      body = JSON.stringify(br);
    } else if (/\/user\/\d+\/leagues\/nfl\/2026$/.test(url)) {
      body = '[]';                                       // 2026 doesn't exist yet
    }
    return resp(c, body);
  };
  Date.now = sc.now ? () => sc.now : realNow;
  const { F, S } = fresh();
  const ds = await F.loadLeague(LEAGUE, () => {}, { season: LEAGUE, now: sc.now || undefined });
  const an = S.analyze(ds);
  global.fetch = realFetch; Date.now = realNow;
  return { ds, an };
}

const gradeVec = (an) => an.trades.map((t) => t.sides.map((s) =>
  [s.rosterId, s.grade, s.net.toFixed(9), s.fleece || '-'].join(':')).join(' ')).join('\n');

async function renderText(pw, ds, an, width) {
  const browser = await pw.chromium.launch();
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setContent('<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div class="wrap"><main id="app"></main></div></body></html>');
  await page.addStyleTag({ path: SITE + 'styles.css' });
  for (const m of ['fetch.js', 'scoring.js', 'copy.js', 'render.js']) await page.addScriptTag({ path: SITE + m });
  await page.evaluate(({ ds, an }) => {
    window.SleeperRender.renderResults(document.getElementById('app'), ds, an, () => {});
  }, { ds, an });
  const text = await page.evaluate(() => document.body.innerText);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  await browser.close();
  return { text, errors, overflow };
}

// Wording that must never appear on a finished season's page.
const LIVE_WORDS = [/so far/i, /\blive\b/i, /in progress/i, /as of week/i, /skip to week/i,
  /too fresh/i, /check back/i, /not graded yet/i, /since the deal/i, /through week \d+,/i, /\$\{/];

(async () => {
  let fails = 0;
  const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) fails++; };
  const R = {};
  for (const k of ['A', 'B', 'C', 'D']) R[k] = await run(k);

  console.log('A  week 17 in progress');
  ok(!R.A.ds.meta.seasonComplete, 'season reads live');
  ok(R.A.ds.meta.maxWeek === 16, `graded through week 16 (got ${R.A.ds.meta.maxWeek})`);
  ok(R.A.an.champion == null, `no champion crowned (got ${R.A.an.champion})`);

  console.log('B  title game final, Sleeper still post_season with stale metadata');
  ok(R.B.ds.meta.seasonComplete, 'season reads finished');
  ok(R.B.ds.meta.maxWeek === 17, `graded through week 17 (got ${R.B.ds.meta.maxWeek})`);
  ok(String(R.B.an.champion) === String(R.D.an.champion), `champion = real champion ${R.D.an.champion} (got ${R.B.an.champion}; stale metadata says ${PREV_CHAMP})`);
  ok(gradeVec(R.B.an) === gradeVec(R.D.an), 'every grade, net and fleece flag identical to the finished season');
  const pickB = R.B.ds.seasonChain.find((c) => c.season === '2025');
  ok(pickB && pickB.over, 'season picker / league list know the season is over');

  console.log('C  title game final, winner not recorded yet');
  ok(R.C.ds.meta.seasonComplete, 'season reads finished');
  ok(R.C.an.champion == null, `crowns nobody rather than last year's champ (got ${R.C.an.champion})`);
  ok(gradeVec(R.C.an) === gradeVec(R.D.an), 'grades identical to the finished season');

  console.log('Title-week estimate (picker labels) vs the real bracket math');
  {
    const { F } = fresh();
    for (const [n, start, type] of [[4, 15, 0], [4, 14, 1], [6, 15, 0], [6, 14, 0], [8, 14, 0], [4, 15, 2], [10, 14, 0]]) {
      const rounds = n <= 2 ? 1 : n <= 4 ? 2 : n <= 8 ? 3 : 4;
      const fakeBracket = Array.from({ length: rounds }, (_, i) => ({ r: i + 1 }));
      const real = F.championshipWeek(fakeBracket, start, type);
      const est = F.estTitleWeek({ playoff_teams: n, playoff_week_start: start, playoff_round_type: type });
      ok(est === real, `${n} teams, start wk ${start}, round type ${type}: title week ${est}`);
    }
  }

  console.log('D  control (real complete season)');
  ok(R.D.ds.meta.seasonComplete && R.D.an.champion != null, `complete, champion ${R.D.an.champion}`);

  let pw = null;
  try { pw = require('playwright'); } catch (e) { console.log('  (Playwright not installed — skipping page-text checks)'); }
  if (pw) {
    console.log('Rendered page text');
    const T = {};
    for (const k of ['A', 'B', 'D']) for (const w of [900, 390]) {
      const r = await renderText(pw, R[k].ds, R[k].an, w);
      T[k + w] = r.text;
      ok(r.errors.length === 0, `${k} @${w}px: no console errors${r.errors.length ? ' — ' + r.errors[0] : ''}`);
      ok(!r.overflow, `${k} @${w}px: no horizontal overflow`);
    }
    ok(/in progress/i.test(T.A900), 'A shows the in-progress note');
    const hits = (t) => LIVE_WORDS.filter((re) => re.test(t)).map(String);
    ok(hits(T.B900).length === 0, `B has no live/so-far wording${hits(T.B900).length ? ': ' + hits(T.B900).join(' ') : ''}`);
    ok(hits(T.D900).length === 0, `D has no live/so-far wording${hits(T.D900).length ? ': ' + hits(T.D900).join(' ') : ''}`);
    ok(T.B900 === T.D900, 'B page text identical to the finished season, word for word');
    if (T.B900 !== T.D900) {
      const a = T.B900.split('\n'), b = T.D900.split('\n');
      let shown = 0;
      for (let i = 0; i < Math.max(a.length, b.length) && shown < 6; i++) {
        if (a[i] !== b[i]) { console.log('     B: ' + a[i] + '\n     D: ' + b[i]); shown++; }
      }
    }
  }
  console.log(fails ? `switch-over: ${fails} FAIL` : 'switch-over: PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
