/* tools/self_ai_flow.js — end-to-end objective-flow validation for the bot AI.

   Boots the *real* game.js under Node with the same fake DOM/WebGL approach as
   tools/headless.js, then instruments a long simulation and reports:
     1. rounds that actually END (phase end / next round, scoreT/scoreCT delta)
     2. T bot bomb plants (round.bombPlanted, bomb pos, plantProgress) and
        CT retake + defuse (bots within 6 m of bomb, wantUse near it,
        round.defuseProgress, defuse-completed rounds)
     3. per-bot distance travelled, 60 s stuck windows, falls below the map
        (pos.y < -3), frames with the body inside world solids
     4. grenades thrown (per team/type) and shots fired / kills / deaths
   Usage:  node tools/self_ai_flow.js [--frames N] [--verbose]
   Exit code 0 when the flow looks healthy, 1 otherwise. */

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
function argNum(name, def) { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : def; }
const FRAMES = argNum('frames', 12000);
const VERBOSE = argv.includes('--verbose');

/* ------------------------------ fake WebGL ------------------------------ */
function makeGL() {
  const gl = {};
  const enums = ['DEPTH_TEST', 'LEQUAL', 'CCW', 'CULL_FACE', 'BLEND', 'SRC_ALPHA', 'ONE', 'ONE_MINUS_SRC_ALPHA',
    'TRIANGLES', 'TRIANGLE_STRIP', 'ARRAY_BUFFER', 'STATIC_DRAW', 'DYNAMIC_DRAW', 'FLOAT', 'UNSIGNED_BYTE',
    'TEXTURE_2D', 'TEXTURE_MIN_FILTER', 'TEXTURE_MAG_FILTER', 'NEAREST', 'CLAMP_TO_EDGE', 'TEXTURE_WRAP_S',
    'TEXTURE_WRAP_T', 'RGBA', 'FRAMEBUFFER', 'COLOR_ATTACHMENT0', 'DEPTH_ATTACHMENT', 'RENDERBUFFER',
    'DEPTH_COMPONENT16', 'COLOR_BUFFER_BIT', 'DEPTH_BUFFER_BIT', 'VERTEX_SHADER', 'FRAGMENT_SHADER',
    'COMPILE_STATUS', 'LINK_STATUS', 'ACTIVE_UNIFORMS', 'ACTIVE_ATTRIBUTES', 'TEXTURE0', 'FRAMEBUFFER_COMPLETE',
    'MAX_TEXTURE_SIZE', 'MAX_VERTEX_ATTRIBS', 'FUNC_ADD', 'ONE_MINUS_SRC_COLOR', 'SRC_COLOR'];
  let e = 1;
  for (const k of enums) gl[k] = e++;
  for (const k of ['createShader', 'shaderSource', 'compileShader', 'createProgram', 'attachShader', 'linkProgram',
    'useProgram', 'bindBuffer', 'bufferData', 'bufferSubData', 'enableVertexAttribArray', 'vertexAttribPointer',
    'uniform1f', 'uniform1i', 'uniform2f', 'uniform3f', 'uniform4f', 'uniform3fv', 'uniform2fv', 'uniformMatrix4fv',
    'drawArrays', 'drawElements', 'enable', 'disable', 'depthFunc', 'depthMask', 'frontFace', 'clearColor', 'clear',
    'viewport', 'bindFramebuffer', 'framebufferTexture2D', 'framebufferRenderbuffer', 'bindRenderbuffer',
    'renderbufferStorage', 'bindTexture', 'texImage2D', 'texParameteri', 'activeTexture', 'deleteFramebuffer',
    'deleteTexture', 'deleteRenderbuffer', 'flush', 'finish', 'readPixels', 'getExtension', 'blendFunc',
    'blendFuncSeparate', 'blendEquation', 'polygonOffset', 'colorMask', 'scissor', 'lineWidth', 'hint',
    'generateMipmap', 'texSubImage2D']) {
    gl[k] = function () { return undefined; };
  }
  gl.createShader = () => ({}); gl.createProgram = () => ({}); gl.createBuffer = () => ({});
  gl.createTexture = () => ({}); gl.createRenderbuffer = () => ({}); gl.createFramebuffer = () => ({});
  gl.getShaderParameter = () => true;
  gl.getProgramParameter = (p, k) => (k === gl.LINK_STATUS ? true : 0);
  gl.getShaderInfoLog = () => '';
  gl.getProgramInfoLog = () => '';
  gl.getUniformLocation = () => null;
  gl.getAttribLocation = () => 0;
  gl.getParameter = () => 16;
  gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
  return gl;
}

/* ------------------------------ fake DOM ------------------------------- */
function makeEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(), style: {}, dataset: {}, children: [],
    classList: { add() { }, remove() { }, toggle() { }, contains() { return false; } },
    _text: '', _html: '',
    get textContent() { return el._text; }, set textContent(v) { el._text = String(v); },
    get innerHTML() { return el._html; }, set innerHTML(v) { el._html = String(v); el.children = []; },
    appendChild(c) { el.children.push(c); c.parentNode = el; return c; },
    removeChild(c) { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); return c; },
    insertBefore(c) { el.children.push(c); return c; },
    addEventListener() { }, removeEventListener() { }, setAttribute() { }, getAttribute() { return null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 1280, height: 720 }; },
    focus() { }, blur() { }, requestPointerLock() { }, querySelector() { return null; },
    querySelectorAll() { return []; }, getContext() { return null; }, parentNode: null,
    offsetWidth: 1280, offsetHeight: 720, clientWidth: 1280, clientHeight: 720, width: 1280, height: 720
  };
  el.style = new Proxy({}, { get: () => '', set: () => true });
  return el;
}
function makeDocument() {
  const byId = {};
  const doc = {
    head: makeEl('head'), body: makeEl('body'), documentElement: makeEl('html'),
    createElement: (t) => makeEl(t),
    createElementNS: (ns, t) => makeEl(t),
    createTextNode: (t) => ({ textContent: t }),
    getElementById: (id) => { if (!byId[id]) { const e = makeEl('div'); e.id = id; byId[id] = e; } return byId[id]; },
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener() { }, removeEventListener() { },
    exitPointerLock() { }, pointerLockElement: null
  };
  return doc;
}

const sandbox = {
  console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => { },
  performance: { now: () => Date.now() },
  requestAnimationFrame: () => 1, cancelAnimationFrame: () => { },
  devicePixelRatio: 1, navigator: { userAgent: 'node-flow', language: 'zh-CN' },
  location: { href: 'file:///index.html', reload() { } },
  innerWidth: 1280, innerHeight: 720,
  addEventListener() { }, removeEventListener() { },
  matchMedia: () => ({ matches: false, addEventListener() { } }),
  Promise, Math, Date, JSON, Object, Array, String, Number, Boolean, Error, Map, Set, WeakMap,
  Float32Array, Uint8Array, Uint16Array, Int32Array, Float64Array, ArrayBuffer,
  parseFloat, parseInt, isNaN, isFinite, encodeURIComponent, decodeURIComponent
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
sandbox.document = makeDocument();
const canvas = makeEl('canvas');
canvas.id = 'view';
canvas.getContext = (t) => (t === 'webgl' || t === 'experimental-webgl') ? makeGL() : null;
sandbox.document.getElementById('view').getContext = canvas.getContext;
sandbox.AudioContext = undefined;
sandbox.webkitAudioContext = undefined;
sandbox.CS_BOOT_ERRORS = [];
const ctx = vm.createContext(sandbox);

const FILES = ['core.js', 'audio.js', 'map.js', 'weapons.js', 'grenades.js', 'ai.js', 'hud.js', 'game.js'];
const loadErrors = [];
for (const f of FILES) {
  const p = path.join(ROOT, 'src', f);
  if (!fs.existsSync(p)) { loadErrors.push('missing ' + f); continue; }
  try { vm.runInContext(fs.readFileSync(p, 'utf8'), ctx, { filename: 'src/' + f }); }
  catch (e) { loadErrors.push('load ' + f + ': ' + (e && (e.stack || e))); }
}
const CS = sandbox.CS;
if (!CS || !CS.Game) { console.error('FAIL: no CS.Game'); for (const e of loadErrors) console.error(e); process.exit(1); }
if (!CS.Game.boot) { console.error('FAIL: CS.Game.boot missing'); process.exit(1); }

/* -------------------------------- boot -------------------------------- */
const runErrors = [];
function safe(label, fn) { try { return fn(); } catch (e) { runErrors.push(label + ': ' + (e && (e.stack || e))); return null; } }
safe('boot', () => CS.Game.boot());
if (CS.Game.startMatch) safe('startMatch', () => CS.Game.startMatch());

const G = CS.Game;
if (!G.actors || !G.actors.length) { console.error('FAIL: no actors after boot/startMatch'); process.exit(1); }
const dt = 1 / 60;
const actorStat = new Map();
function nadeTotal(a) {
  const g = a.grenades || {};
  let n = 0;
  for (const k in g) if (g.hasOwnProperty(k)) n += g[k] || 0;
  return n;
}
function initStat(a) {
  actorStat.set(a.id, {
    id: a.id, name: a.name, team: a.team, isBot: a.isBot,
    dist: 0, minY: a.pos.y, maxY: a.pos.y,
    below: 0, inside: 0, aliveFrames: 0,
    kills0: a.kills || 0, deaths0: a.deaths || 0,
    shots: 0, lastShotIdx: a.weapon ? (a.weapon.shotIndex || 0) : 0,
    nades0: nadeTotal(a), lastNade: nadeTotal(a),
    lastNadeTypes: Object.assign({}, a.grenades || {}),
    buckets: [], bucketStart: G.time, bucketDist: 0,
    lastX: a.pos.x, lastZ: a.pos.z
  });
}
for (const a of G.actors) initStat(a);
const botIds = G.actors.filter(a => a.isBot).map(a => a.id);

/* ------------------------------ tracking ------------------------------ */
let roundsEnded = 0, roundLog = [];
let plants = 0, plantLog = [];
let defusesCompleted = 0, ctRetakeRounds = 0;
let maxDefuseProgress = 0, maxPlantProgress = 0;
let defuseAttemptFrames = 0, ctNearBombFrames = 0, ctNearBombAfterPlant = 0;
let plantedThisRound = false, defusedThisRound = false, retakeThisRound = false;
let lastPhase = G.round ? G.round.phase : '?';
let lastPlanted = !!(G.round && G.round.bombPlanted);
let lastBombPos = null;
let simErrors = 0;
const nadeByTeam = { T: 0, CT: 0 };
const nadeByType = { he: 0, flash: 0, smoke: 0, molly: 0, decoy: 0 };
const killsByTeam = { T: 0, CT: 0 };
let shotsTotal = 0, playerDamageTaken = 0;

function trackFrame() {
  const r = G.round || {};
  /* new round started: reset per-round objective flags */
  if (lastPhase === 'end' && r.phase === 'freeze') {
    plantedThisRound = false; defusedThisRound = false; retakeThisRound = false;
  }
  /* round transitions */
  if (r.phase !== lastPhase) {
    if (lastPhase === 'live' && r.phase === 'end') {
      roundsEnded++;
      if (roundLog.length < 40) {
        roundLog.push({
          round: r.num, winner: r.winner, reason: r.reason,
          scoreT: r.scoreT, scoreCT: r.scoreCT,
          planted: plantedThisRound, defused: defusedThisRound, retake: retakeThisRound,
          defuseMax: Math.round(maxDefuseProgress * 100) / 100
        });
      }
      if (retakeThisRound) ctRetakeRounds++;
      maxDefuseProgress = 0;
      maxPlantProgress = 0;
    }
    lastPhase = r.phase;
  }
  /* plants */
  if (r.bombPlanted && !lastPlanted) {
    plants++;
    plantedThisRound = true;
    lastBombPos = (G.bomb && G.bomb.pos) ? { x: G.bomb.pos.x, y: G.bomb.pos.y, z: G.bomb.pos.z } : null;
    if (plantLog.length < 40) plantLog.push({ round: r.num, t: Math.round(G.time), pos: lastBombPos });
    ctNearBombAfterPlant = 0;
    maxDefuseProgress = 0;
  }
  lastPlanted = !!r.bombPlanted;
  if (r.plantProgress > maxPlantProgress) maxPlantProgress = r.plantProgress;
  if (r.defuseProgress > maxDefuseProgress) {
    maxDefuseProgress = r.defuseProgress;
    if (maxDefuseProgress >= 0.99) { defusesCompleted++; defusedThisRound = true; }
  }

  /* CT retake / defuse behaviour after a plant */
  if (r.bombPlanted && lastBombPos) {
    let near = 0;
    for (const a of G.actors) {
      if (!a.alive || a.team !== 'CT') continue;
      const d = Math.hypot(a.pos.x - lastBombPos.x, a.pos.z - lastBombPos.z);
      if (d < 6) { near++; ctNearBombFrames++; retakeThisRound = true; }
      if (d < 1.7 && a.intent && a.intent.wantUse) defuseAttemptFrames++;
    }
    if (near > ctNearBombAfterPlant) ctNearBombAfterPlant = near;
  }

  /* per actor */
  for (const a of G.actors) {
    let st = actorStat.get(a.id);
    if (!st) { initStat(a); st = actorStat.get(a.id); }
    if (!a.alive) {
      st.lastX = a.pos.x; st.lastZ = a.pos.z;
      continue;
    }
    st.aliveFrames++;
    const dx = a.pos.x - st.lastX, dz = a.pos.z - st.lastZ;
    const d = Math.hypot(dx, dz);
    st.dist += d;
    st.bucketDist += d;
    if (a.pos.y < st.minY) st.minY = a.pos.y;
    if (a.pos.y > st.maxY) st.maxY = a.pos.y;
    if (a.pos.y < -3) st.below++;
    if (CS.Collide && CS.Collide.overlapAny) {
      const r0 = a.radius || 0.36;
      const hit = CS.Collide.overlapAny(
        { x: a.pos.x - r0, y: a.pos.y + 0.05, z: a.pos.z - r0 },
        { x: a.pos.x + r0, y: a.pos.y + Math.max(0.5, (a.height || 1.75) - 0.15), z: a.pos.z + r0 });
      if (hit) st.inside++;
    }
    st.lastX = a.pos.x; st.lastZ = a.pos.z;
    /* 60 s window while alive and not frozen */
    if (!a.frozen) {
      if (G.time - st.bucketStart >= 60) {
        st.buckets.push(st.bucketDist);
        st.bucketStart = G.time;
        st.bucketDist = 0;
      }
    } else {
      st.bucketStart = G.time;
      st.bucketDist = 0;
    }
    /* shots */
    const si = a.weapon ? (a.weapon.shotIndex || 0) : 0;
    if (si > st.lastShotIdx) { st.shots += si - st.lastShotIdx; shotsTotal += si - st.lastShotIdx; }
    else if (si < st.lastShotIdx) { st.shots += si; shotsTotal += si; }
    st.lastShotIdx = si;
    /* grenades thrown */
    const nt = nadeTotal(a);
    if (nt < st.lastNade) {
      nadeByTeam[a.team] = (nadeByTeam[a.team] || 0) + (st.lastNade - nt);
    }
    st.lastNade = nt;
    const gg = a.grenades || {};
    for (const k in gg) {
      if (!gg.hasOwnProperty(k)) continue;
      const cur = gg[k] || 0, prev = st.lastNadeTypes[k] || 0;
      if (cur < prev) nadeByType[k] = (nadeByType[k] || 0) + (prev - cur);
      st.lastNadeTypes[k] = cur;
    }
  }
  if (G.player) {
    playerDamageTaken = Math.max(playerDamageTaken, 100 - (G.player.health || 0));
  }
}

/* --------------------------------- run -------------------------------- */
const t0 = Date.now();
for (let i = 0; i < FRAMES; i++) {
  try {
    G.tick(dt);
    trackFrame();
  } catch (e) {
    simErrors++;
    if (simErrors <= 3) runErrors.push('tick ' + i + ': ' + (e && (e.stack || e)));
  }
  if (i % 60 === 0) {
    const r = G.round || {};
    if (r.phase === 'live' && lastBombPos) {
      /* keep bomb pos fresh in case game moves it */
      if (G.bomb && G.bomb.pos) lastBombPos = { x: G.bomb.pos.x, y: G.bomb.pos.y, z: G.bomb.pos.z };
    }
  }
}
const simSeconds = G.time || (FRAMES * dt);

/* ------------------------------- report ------------------------------- */
console.log('=== AI OBJECTIVE FLOW TEST ===');
console.log('frames=' + FRAMES + '  simulated=' + Math.round(simSeconds) + 's  wall=' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
console.log('round: num=' + (G.round ? G.round.num : '?') + ' phase=' + (G.round ? G.round.phase : '?') +
  ' timer=' + (G.round ? (G.round.timer || 0).toFixed(1) : '?') +
  ' score T:' + (G.round ? G.round.scoreT : '?') + ' CT:' + (G.round ? G.round.scoreCT : '?'));
console.log('rounds ended: ' + roundsEnded);
for (const l of roundLog) {
  console.log('  R' + l.round + ' -> ' + l.winner + ' (' + l.reason + ')  score ' + l.scoreT + ':' + l.scoreCT +
    ' planted=' + l.planted + ' retake=' + l.retake + ' defused=' + l.defused + ' defuseMax=' + l.defuseMax);
}
console.log('plants: ' + plants + (plantLog.length ? '  latest=' + JSON.stringify(plantLog[plantLog.length - 1]) : ''));
console.log('max plantProgress: ' + maxPlantProgress.toFixed(2) + '   max defuseProgress: ' + maxDefuseProgress.toFixed(2) +
  '   defuses completed: ' + defusesCompleted + '   rounds where CT reached bomb (<6m): ' + ctRetakeRounds);
console.log('defuse attempts (frames CT<1.7m with wantUse): ' + defuseAttemptFrames +
  '   CT frames near bomb (<6m): ' + ctNearBombFrames + '   CT max simultaneously near bomb: ' + ctNearBombAfterPlant);
console.log('shots: ' + shotsTotal + '   grenades thrown: T=' + (nadeByTeam.T || 0) + ' CT=' + (nadeByTeam.CT || 0) +
  '  byType=' + JSON.stringify(nadeByType));
console.log('player damage taken: ' + Math.round(playerDamageTaken) + '   player alive=' + (G.player ? G.player.alive : '?'));

/* per-bot table */
console.log('\nper-bot (bot stats only):');
const rows = [];
let stuckBots = [];
for (const id of botIds) {
  const st = actorStat.get(id);
  if (!st) continue;
  const a = G.actors.find(x => x.id === id);
  const kills = a ? (a.kills || 0) - st.kills0 : 0;
  const deaths = a ? (a.deaths || 0) - st.deaths0 : 0;
  killsByTeam[st.team] = (killsByTeam[st.team] || 0) + kills;
  let slowWindows = 0, totalWindows = 0;
  for (const d of st.buckets) { totalWindows++; if (d < 2) slowWindows++; }
  const stuck = slowWindows > 0;
  if (stuck) stuckBots.push(st.name + '(' + st.team + ')');
  rows.push({
    name: st.name, team: st.team, dist: Math.round(st.dist), kills, deaths,
    shots: st.shots, minY: st.minY.toFixed(2), below: st.below, inside: st.inside,
    windows: st.buckets.map(d => Math.round(d)), slowWindows
  });
}
rows.sort((a, b) => a.dist - b.dist);
for (const r of rows) {
  console.log('  ' + (r.name + '          ').slice(0, 10) + ' ' + r.team + ' dist=' + (r.dist + 'm').padEnd(7) +
    ' K/D=' + r.kills + '/' + r.deaths + ' shots=' + r.shots + ' minY=' + r.minY +
    ' falls=' + r.below + ' insideSolid=' + r.inside + ' 60sWindows=' + JSON.stringify(r.windows));
}
console.log('kills: T=' + (killsByTeam.T || 0) + ' CT=' + (killsByTeam.CT || 0));
const ctKills = (killsByTeam.CT || 0);
console.log('stuck bots (a 60s alive window with <2m travelled): ' + (stuckBots.length ? stuckBots.join(', ') : 'none'));
if (CS.AI && CS.AI.debugInfo) {
  const dbg = CS.AI.debugInfo();
  console.log('AI.debugInfo: bots=' + dbg.bots + ' alive=' + dbg.alive + ' nav=' + dbg.nav +
    ' stats=' + JSON.stringify(dbg.stats));
}
if (VERBOSE) {
  for (const e of runErrors) console.log('ERR ' + e);
}
const fellBelow = rows.some(r => r.below > 0);
const inside = rows.some(r => r.inside > 3);
const fights = (killsByTeam.T || 0) + (killsByTeam.CT || 0) > 0 || shotsTotal > 0;
const objectivesOk = plants > 0 && roundsEnded > 0;
const checks = [
  ['rounds end and score changes', roundsEnded > 0],
  ['T bots plant the bomb', plants > 0],
  ['CT bots retake toward bomb (<6m)', ctRetakeRounds > 0 || ctNearBombFrames > 0 || maxDefuseProgress > 0],
  ['bots fight (shots/kills > 0)', fights],
  ['no bot falls below map (y<-3)', !fellBelow],
  ['no bot stuck inside solids', !inside],
  ['no per-bot 60s travel <2m (stuck)', stuckBots.length === 0],
  ['zero sim exceptions', simErrors === 0 && runErrors.length === 0]
];
let pass = true;
console.log('');
for (const [name, ok] of checks) {
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name);
  if (!ok) pass = false;
}
for (const e of runErrors.slice(0, 5)) console.log('ERR ' + e);
console.log('\n' + (pass ? 'PASS' : 'FAIL'));
process.exit(pass ? 0 : 1);
