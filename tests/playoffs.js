/* v5.6 — playoff-weeks replay.
   node tests/playoffs.js            (needs network to api.sleeper.app)
   node tests/playoffs.js --dump DIR (also writes each scenario's page text)

   Most first visits will land during fantasy playoffs, a state the live
   page has never been checked in. This replays Cam's League 2025 (6-team
   playoff, weeks 15–17) as if it were live, with the clock, Sleeper's league
   status and the winners bracket rewound to what Sleeper shows at that time:

     P14  Tue after week 14  regular season over, bracket seeded, no games yet
     P15  Tue after week 15  round 1 decided; semifinals set, not played
     P16  Tue after week 16  semis decided; title game set, not played

   Checks: graded through the right week, no champion yet, the half-played
   next week moves no grade / net / fleece flag,
   the page has the in-progress note and no finished-season wording, and
   a clean headless render at 900px and 390px. */
const path = require('path');
const fs = require('fs');
const SITE = path.join(__dirname, '..', 'site') + '/';
const LEAGUE = '1256669489072721920';        // Cam's 2025
const realFetch = global.fetch;
const realNow = Date.now;
const cache = new Map();
const dumpIdx = process.argv.indexOf('--dump');
const DUMP = dumpIdx > 0 ? process.argv[dumpIdx + 1] : null;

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

/* What Sleeper's winners bracket looks like after week `fin`, given the
   finished one: games in rounds not yet played have no winner/loser, and
   slots fed by an unplayed game (t1_from / t2_from) are still empty. Byes
   and round-1 seeds are known once the regular season ends. (Matches the
   live Cam's 2026 bracket shape on Nov 30, 2026.) */
function rewindBracket(br, fin, playoffStart) {
  const roundOver = (r) => playoffStart + r - 1 <= fin;      // round type 0: one week per round
  return br.map((m) => {
    const o = Object.assign({}, m);
    if (!roundOver(m.r)) { o.w = null; o.l = null; }
    if (!roundOver(m.r - 1)) {
      if (m.t1_from) o.t1 = null;
      if (m.t2_from) o.t2 = null;
    }
    return o;
  });
}

const SCEN = {
  P14: { fin: 14 },
  P15: { fin: 15 },
  P16: { fin: 16 },
};

async function run(key, hideNext) {
  const sc = SCEN[key];
  const lastData = hideNext ? sc.fin : sc.fin + 1;   // the week in progress has partial stats
  const now = finalAt(sc.fin) + 3600000;
  global.fetch = async (url) => {
    const c = await cachedFetch(url);
    if (!c.ok) return resp(c, c.body);
    let body = c.body;
    if (/\/state\/nfl$/.test(url)) {
      body = JSON.stringify({ season: '2025', league_season: '2025', league_create_season: '2025', previous_season: '2024', week: sc.fin + 1, season_type: sc.fin >= 14 ? 'post' : 'regular' });
    } else if (/\/league\/\d+$/.test(url)) {
      const lg = JSON.parse(body);
      if (lg.season === '2025') {
        lg.status = sc.fin >= 14 ? 'post_season' : 'in_season';
        // Before the season is marked complete Sleeper still carries LAST
        // season's champion here.
        lg.metadata = Object.assign({}, lg.metadata, { latest_league_winner_roster_id: '4' });
      }
      body = JSON.stringify(lg);
    } else if (/\/winners_bracket$/.test(url) && url.includes(LEAGUE)) {
      body = JSON.stringify(rewindBracket(JSON.parse(body), sc.fin, 15));
    } else if (/\/losers_bracket$/.test(url) && url.includes(LEAGUE)) {
      body = '[]';
    } else if (/\/user\/\d+\/leagues\/nfl\/2026$/.test(url)) {
      body = '[]';                                       // 2026 doesn't exist yet
    } else if (/\/stats\/nfl\/regular\/2025\/(\d+)/.test(url)) {
      const wk = Number(url.match(/\/regular\/2025\/(\d+)/)[1]);
      if (wk > lastData) body = '{}';                 // the future hasn't happened
    } else if (new RegExp(`/league/${LEAGUE}/matchups/(\\d+)$`).test(url)) {
      const wk = Number(url.match(/\/matchups\/(\d+)$/)[1]);
      if (wk > lastData) body = '[]';
    } else if (new RegExp(`/league/${LEAGUE}/transactions/(\\d+)$`).test(url)) {
      const tx = JSON.parse(body).filter((t) => (t.created || 0) <= now);
      body = JSON.stringify(tx);
    }
    return resp(c, body);
  };
  Date.now = () => now;
  const { F, S } = fresh();
  let ds, an;
  try {
    ds = await F.loadLeague(LEAGUE, () => {}, { season: LEAGUE, now });
    an = S.analyze(ds);
  } finally {
    global.fetch = realFetch; Date.now = realNow;
  }
  return { ds, an };
}

function knockedOutStaysOut(ds) {
  for (const g of ds.winnersBracket) {
    if (g.placement !== null && g.placement !== 1) continue;
    if (g.loser === null || g.weeks[g.weeks.length - 1] > ds.meta.maxWeek) continue;
    if ((ds.bracketAlive[g.loser] || 0) !== g.weeks[g.weeks.length - 1]) return false;
  }
  return true;
}

const gradeVec = (an) => (an.trades || []).map((t) => t.sides.map((s) =>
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

// Wording that must never appear while the playoffs are still going.
const FINISHED_WORDS = [/league champion/i, /won the (title|league|championship)/i,
  /\bthe rest of the way\b/i, /final standings/i, /\$\{/, /undefined|NaN/];

(async () => {
  let fails = 0;
  const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) fails++; };
  const R = {};
  for (const k of Object.keys(SCEN)) R[k] = await run(k);

  // Control: the same replay with the week in progress removed entirely.
  // Half-played games (Thursday's stats are in by Friday) must not move a
  // single grade.
  const C = {};
  for (const k of Object.keys(SCEN)) C[k] = await run(k, true);

  {
    const { F } = fresh();
    const done = await F.loadLeague(LEAGUE, () => {}, { season: LEAGUE });
    console.log('Finished 2025 (control)');
    ok(knockedOutStaysOut(done), `knocked-out teams stop counting as in the playoffs ${JSON.stringify(done.bracketAlive)}`);
  }

  let pw = null;
  try { pw = require('playwright'); } catch (e) { console.log('  (Playwright not installed — skipping page checks)'); }

  for (const k of Object.keys(SCEN)) {
    const { ds, an } = R[k];
    const fin = SCEN[k].fin;
    console.log(`${k}  after week ${fin} is final`);
    ok(!ds.meta.seasonComplete, 'season reads live');
    ok(ds.meta.maxWeek === fin, `graded through week ${fin} (got ${ds.meta.maxWeek})`);
    ok(ds.meta.championshipWeek === 17, `title week 17 (got ${ds.meta.championshipWeek})`);
    ok(an.champion == null, `no champion yet (got ${an.champion})`);
    { const gv = gradeVec(C[k].an), gr = gradeVec(an);
      ok(gv === gr, `the half-played week ${fin + 1} moves no grade`);
      if (gv !== gr && process.env.DEBUG) console.log(gv + '\n---\n' + gr); }
    // Knocked out means out: a team that lost a title-path game is not "in
    // the playoffs" for the 5th- or 3rd-place game that follows.
    ok(knockedOutStaysOut(ds), `knocked-out teams stop counting as in the playoffs ${JSON.stringify(ds.bracketAlive)}`);
    if (pw) {
      for (const w of [900, 390]) {
        const r = await renderText(pw, ds, an, w);
        ok(r.errors.length === 0, `@${w}px: no console errors${r.errors.length ? ' — ' + r.errors[0] : ''}`);
        ok(!r.overflow, `@${w}px: no horizontal overflow`);
        if (w === 900) {
          ok(/in progress/i.test(r.text), 'shows the in-progress note');
          const hits = FINISHED_WORDS.filter((re) => re.test(r.text)).map(String);
          ok(hits.length === 0, `no finished-season wording${hits.length ? ': ' + hits.join(' ') : ''}`);
          if (DUMP) { fs.mkdirSync(DUMP, { recursive: true }); fs.writeFileSync(path.join(DUMP, k + '.txt'), r.text); }
        }
      }
    }
  }
  console.log(fails ? `playoff weeks: ${fails} FAIL` : 'playoff weeks: PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
