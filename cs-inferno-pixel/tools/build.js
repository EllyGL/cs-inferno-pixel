/* tools/build.js — inline all classic <script src="src/*.js"> into ONE self-contained HTML.
   Output: cs_inferno.html  (works from file:// by double-click, zero dependencies)
   Usage: node tools/build.js
*/
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const outIdx = argv.indexOf('--out');
const outName = outIdx >= 0 && argv[outIdx + 1] ? argv[outIdx + 1] : 'cs_inferno.html';
const OUT = path.resolve(ROOT, outName);

let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const scriptRe = /<script src="([^"]+)"><\/script>/g;
let m;
const jobs = [];
while ((m = scriptRe.exec(html)) !== null) jobs.push({ tag: m[0], src: m[1] });
if (!jobs.length) { console.error('no script tags found'); process.exit(1); }

let missing = [];
for (const job of jobs) {
  const p = path.join(ROOT, job.src);
  if (!fs.existsSync(p)) { missing.push(job.src); continue; }
  let js = fs.readFileSync(p, 'utf8');
  if (js.indexOf('</script') >= 0) js = js.replace(/<\/script/gi, '<\\/script');
  const header = '\n/* ===== ' + job.src + ' ===== */\n';
  // NOTE: use a function replacement so `$&`, `$'`, `$1`… inside the module source are literal
  html = html.replace(job.tag, () => '<script>' + header + js + '\n</script>');
}
if (missing.length) { console.error('MISSING src files: ' + missing.join(', ')); process.exit(1); }

const size = Buffer.byteLength(html, 'utf8');
fs.writeFileSync(OUT, html, 'utf8');
console.log('built ' + path.relative(ROOT, OUT) + '  (' + (size / 1024).toFixed(1) + ' KB, ' + jobs.length + ' modules inlined)');
