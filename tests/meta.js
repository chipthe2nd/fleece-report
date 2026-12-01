/* v5.3: link-preview tags, checked the way a chat app sees the page —
   raw HTML, no JavaScript. Fails on missing tags or a wrong-size image;
   warns (doesn't fail) while og:image is still a relative path. */
const fs = require('fs'), path = require('path');
const SITE = path.join(__dirname, '..', 'site');
const html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const tag = (attr, key) => {
  const re = new RegExp(`<meta\\s+${attr}="${key.replace(/[:.]/g, '\\$&')}"\\s+content="([^"]*)"`, 'i');
  const m = html.match(re); return m ? m[1] : null;
};
for (const k of ['og:type', 'og:site_name', 'og:title', 'og:description', 'og:image', 'og:image:width', 'og:image:height', 'og:image:alt'])
  ok(!!tag('property', k), `${k} present`);
for (const k of ['twitter:card', 'twitter:title', 'twitter:image']) ok(!!tag('name', k), `${k} present`);
ok(tag('name', 'twitter:card') === 'summary_large_image', 'twitter card is the large-image kind');
ok((tag('property', 'og:title') || '').length <= 70, 'og:title fits a chat preview (≤70 chars)');
ok((tag('property', 'og:description') || '').length <= 200, 'og:description ≤200 chars');

// image: exists, 1200×630, small enough for WhatsApp/GroupMe (~300KB)
const img = tag('property', 'og:image') || '';
const file = path.join(SITE, img.replace(/^https?:\/\/[^/]+\//, ''));
ok(fs.existsSync(file), `image file exists (${path.basename(file)})`);
if (fs.existsSync(file)) {
  const b = fs.readFileSync(file);
  let w = 0, h = 0;
  if (b[0] === 0xFF && b[1] === 0xD8) {               // JPEG: find SOFn
    for (let i = 2; i < b.length;) {
      if (b[i] !== 0xFF) { i++; continue; }
      const mk = b[i + 1], len = b.readUInt16BE(i + 2);
      if (mk >= 0xC0 && mk <= 0xC3) { h = b.readUInt16BE(i + 5); w = b.readUInt16BE(i + 7); break; }
      i += 2 + len;
    }
  } else if (b.toString('ascii', 1, 4) === 'PNG') { w = b.readUInt32BE(16); h = b.readUInt32BE(20); }
  ok(w === 1200 && h === 630, `image is 1200×630 (got ${w}×${h})`);
  ok(b.length < 300 * 1024, `image under 300KB (${Math.round(b.length / 1024)}KB)`);
  ok(String(w) === tag('property', 'og:image:width') && String(h) === tag('property', 'og:image:height'), 'declared size matches the file');
}
ok(fs.existsSync(path.join(SITE, 'apple-touch-icon.png')), 'apple-touch-icon.png exists');
if (!/^https:\/\//.test(img)) console.log('warn og:image is relative — some apps need the full https:// address (set SITE_URL in index.html)');
console.log(fails ? `\nlink previews: ${fails} FAIL` : '\nlink previews: PASS');
process.exit(fails ? 1 : 0);
