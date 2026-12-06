/* tools/smoke_html.js — structural + parse validation of the bundled single-file build.
   Usage: node tools/smoke_html.js
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const file = path.join(ROOT, 'cs_inferno.html');
if (!fs.existsSync(file)) { console.error('missing cs_inferno.html — run tools/build.js first'); process.exit(1); }
const html = fs.readFileSync(file, 'utf8');
const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const external = [...html.matchAll(/<script[^>]+src=/g)];
console.log('file size: ' + (Buffer.byteLength(html) / 1024).toFixed(1) + ' KB');
console.log('inline script blocks: ' + blocks.length + '  external script tags: ' + external.length);
const required = ['core.js', 'render2d.js', 'audio.js', 'map.js', 'weapons.js', 'grenades.js', 'ai.js', 'hud.js', 'game.js'];
let ok = true;
for (const mod of required) {
  const found = blocks.some(block => block.startsWith('\n/* ===== src/' + mod + ' ===== */\n'));
  console.log((found ? 'OK   ' : 'MISS ') + mod);
  if (!found) ok = false;
}
// parse each block
let parseErr = 0;
for (let i = 0; i < blocks.length; i++) {
  try { new vm.Script(blocks[i], { filename: 'block' + i }); }
  catch (e) { parseErr++; console.error('parse error in block ' + i + ': ' + e.message); }
}
console.log('parse errors: ' + parseErr);
// forbidden external deps
const bad = [];
if (/https?:\/\/(?!www\.w3\.org)/.test(html)) bad.push('external URL in html');
if (/type="module"/.test(html)) bad.push('ES module script');
if (/\bimport\s+.*from\s+['"]/.test(html)) bad.push('import statement');
if (/<link[^>]+href=/.test(html)) bad.push('external stylesheet/link');
console.log('external dependency issues: ' + (bad.length ? bad.join('; ') : 'none'));
if (!ok || parseErr || external.length || bad.length) process.exit(2);
console.log('BUNDLE OK');
