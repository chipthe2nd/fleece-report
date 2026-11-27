/* v5.4: Privacy Policy and Terms exist, are linked from the app footer and
   from each other, and say things that are still true of the code.
   Warns (doesn't fail) while [PLACEHOLDERS] remain — fill them before merging. */
const fs = require('fs'), path = require('path');
const SITE = path.join(__dirname, '..', 'site');
const read = (f) => fs.readFileSync(path.join(SITE, f), 'utf8');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const index = read('index.html'), privacy = read('privacy.html'), terms = read('terms.html');
ok(/href="privacy\.html"/.test(index) && /href="terms\.html"/.test(index), 'app footer links both pages');
ok(/href="terms\.html"/.test(privacy) && /href="privacy\.html"/.test(terms), 'pages link each other');
// The policy says "no cookies, no storage, no analytics". Keep the code honest.
const js = fs.readdirSync(SITE).filter((f) => f.endsWith('.js')).map(read).join('\n');
ok(!/localStorage|sessionStorage|indexedDB|document\.cookie/.test(js), 'no cookies or browser storage in site JS (policy says none)');
const hosts = new Set();
for (const f of fs.readdirSync(SITE).filter((f) => /\.(js|html|css)$/.test(f))) {
  for (const m of read(f).matchAll(/(?:src|href)="(https?:\/\/[^/"]+)|fetch\(`?(https?:\/\/[^/`"]+)|API = '(https?:\/\/[^/']+)/g)) hosts.add(new URL(m[1] || m[2] || m[3]).host);
}
const allowed = ['api.sleeper.app', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const extra = [...hosts].filter((h) => !allowed.includes(h) && !/netlify\.com|sleeper\.(com|app)$|google\.com$/.test(h));
ok(extra.length === 0, `site only loads from hosts the policy names${extra.length ? ' — new: ' + extra.join(', ') : ''}`);
const holes = [...new Set([privacy, terms].join('\n').match(/\[[A-Z][A-Z ]+\]/g) || [])];
if (holes.length) console.log('warn placeholders still to fill: ' + holes.join(', '));
console.log(fails ? `\nlegal pages: ${fails} FAIL` : '\nlegal pages: PASS');
process.exit(fails ? 1 : 0);
