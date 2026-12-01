/* Render tools/og-image.html → site/og-image.jpg (1200×630, JPEG so it stays
   under the ~300KB some chat apps allow) and
   site/apple-touch-icon.png (180×180). Needs Playwright (dev only — never
   shipped). Usage: node tools/make-og-image.js */
const path = require('path');
const { chromium } = require('playwright');
(async () => {
  const opts = process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
  const b = await chromium.launch(opts);
  const p = await b.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await p.goto('file://' + path.join(__dirname, 'og-image.html'));
  await p.evaluate(() => document.fonts.ready);
  const fams = await p.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family));
  if (!fams.some((f) => /Barlow Condensed/.test(f))) throw new Error('display font did not load — image would use a fallback');
  await p.screenshot({ path: path.join(__dirname, '..', 'site', 'og-image.jpg'), type: 'jpeg', quality: 86 });
  // Home-screen / share-sheet icon: the gold "FR" monogram on field green.
  const i = await b.newPage({ viewport: { width: 180, height: 180 }, deviceScaleFactor: 1 });
  await i.setContent(`<link href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@700&display=swap" rel="stylesheet">
    <style>html,body{margin:0;width:180px;height:180px}body{background:#0F2E1E;display:flex;align-items:center;justify-content:center;
    font:700 96px "Barlow Condensed",sans-serif;color:#E4C874;letter-spacing:.02em;box-shadow:inset 0 0 0 8px #0F2E1E, inset 0 0 0 11px #8A7439}</style>FR`);
  await i.evaluate(() => document.fonts.ready);
  await i.screenshot({ path: path.join(__dirname, '..', 'site', 'apple-touch-icon.png') });
  await b.close();
  console.log('wrote site/og-image.jpg and site/apple-touch-icon.png');
})().catch((e) => { console.error(e); process.exit(1); });
