/* tools/headless.js — run the whole game logic under Node with fake DOM/WebGL.
   Usage:  node tools/headless.js [--frames N] [--verbose] [--map] [--strict]
   Prints boot errors, simulation state, and any runtime exceptions with stacks. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');

const argv = process.argv.slice(2);
function argNum(name, def) { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : def; }
const FRAMES = argNum('frames', 240);
const VERBOSE = argv.includes('--verbose');
const DUMPMAP = argv.includes('--map');
const STRICT = argv.includes('--strict');

/* ---------------- fake WebGL ---------------- */
function makeGL() {
  const gl = {};
  const enums = ['DEPTH_TEST', 'LEQUAL', 'CCW', 'CULL_FACE', 'BLEND', 'SRC_ALPHA', 'ONE', 'ONE_MINUS_SRC_ALPHA',
    'TRIANGLES', 'TRIANGLE_STRIP', 'ARRAY_BUFFER', 'STATIC_DRAW', 'DYNAMIC_DRAW', 'FLOAT', 'UNSIGNED_BYTE',
    'TEXTURE_2D', 'TEXTURE_MIN_FILTER', 'TEXTURE_MAG_FILTER', 'NEAREST', 'CLAMP_TO_EDGE', 'TEXTURE_WRAP_S',
    'TEXTURE_WRAP_T', 'RGBA', 'FRAMEBUFFER', 'COLOR_ATTACHMENT0', 'DEPTH_ATTACHMENT', 'RENDERBUFFER',
    'DEPTH_COMPONENT16', 'COLOR_BUFFER_BIT', 'DEPTH_BUFFER_BIT', 'VERTEX_SHADER', 'FRAGMENT_SHADER',
    'COMPILE_STATUS', 'LINK_STATUS', 'ACTIVE_UNIFORMS', 'ACTIVE_ATTRIBUTES', 'TEXTURE0', 'FRAMEBUFFER_COMPLETE',
    'MAX_TEXTURE_SIZE', 'MAX_VERTEX_ATTRIBS'];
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
    'generateMipmap', 'texSubImage2D', 'bufferSubData', 'catchAll']) {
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

/* ---------------- fake DOM ---------------- */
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

const rafQueue = [];
function requestAnimationFrame(fn) { rafQueue.push(fn); return rafQueue.length; }
function cancelAnimationFrame() { }

const sandbox = {
  console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => { },
  performance: { now: () => Date.now() },
  requestAnimationFrame, cancelAnimationFrame,
  devicePixelRatio: 1, navigator: { userAgent: 'node-headless', language: 'zh-CN' },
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
const loaded = [];
let loadFailed = false;
for (const f of FILES) {
  const p = path.join(ROOT, 'src', f);
  if (!fs.existsSync(p)) { console.error('[load] MISSING ' + f); loadFailed = true; continue; }
  try {
    vm.runInContext(fs.readFileSync(p, 'utf8'), ctx, { filename: 'src/' + f });
    loaded.push(f);
  } catch (e) {
    console.error('[load] FAILED ' + f + ': ' + (e && e.stack || e));
    loadFailed = true;
  }
}
const CS = sandbox.CS;
if (!CS) { console.error('FATAL: no CS namespace'); process.exit(1); }

if (DUMPMAP) {
  if (STRICT && loadFailed) process.exit(2);
  fs.writeFileSync(path.join(ROOT, 'tools', 'map.json'), JSON.stringify(CS.MAP, null, 1));
  console.log('[map] dumped tools/map.json  solids=' + (CS.MAP.solids || []).length + ' navNodes=' + ((CS.MAP.nav || {}).nodes || []).length);
  process.exit(0);
}

/* ---------------- boot ---------------- */
const errors = [];
function guard(label, fn) {
  try { return fn(); } catch (e) { errors.push(label + ': ' + (e && e.stack || e)); return null; }
}
if (CS.Game && CS.Game.boot) {
  guard('boot', () => CS.Game.boot());
} else {
  console.error('[harness] CS.Game.boot missing — modules can still be probed');
}

/* minimal fake game for module probes when game.js is incomplete */
function ensureFakeGame() {
  if (CS.Game && CS.Game.actors && CS.Game.actors.length) return false;
  const mk = (team, isBot, n) => ({
    id: n, name: 'X' + n, team, isBot, pos: { x: team === 'T' ? 0 : 0, y: 0, z: team === 'T' ? -6 : 6 }, vel: { x: 0, y: 0, z: 0 },
    yaw: team === 'T' ? 0 : Math.PI, pitch: 0, radius: 0.36, height: 1.75, eyeHeight: 1.62,
    crouching: false, onGround: true, health: 100, armor: 0, helmet: false, alive: true, money: 800,
    weapon: null, slots: { primary: null, secondary: 'glock', knife: true },
    grenades: { he: 1, flash: 1, smoke: 1, molly: 1, decoy: 1 }, selectedGrenade: null,
    kills: 0, deaths: 0, assists: 0, hasBomb: false, hasKit: false, flashUntil: 0, flashStrength: 0,
    intent: { moveX: 0, moveZ: 0, wantFire: false, wantReload: false, aimYaw: 0, aimPitch: 0, wantJump: false, wantCrouch: false, wantWalk: false, wantUse: false, targetId: null, wantGrenade: null, grenadeUnderhand: false },
    ai: {}
  });
  const actors = [mk('CT', false, 0), mk('CT', true, 1), mk('T', true, 2)];
  CS.Game = CS.Game || {};
  Object.assign(CS.Game, {
    actors, player: actors[0], time: 0, difficulty: 2,
    round: { phase: 'live', timer: 100, num: 1, scoreT: 0, scoreCT: 0, bombPlanted: false, bombTimer: 0, winner: null },
    input: {}, getDef: () => null,
    damage: function () { return 10; }, raycastActors: () => null, raycastAll: () => null,
    applyExplosion: function () { }, applyFlash: function () { }, plantBomb: function () { }, defuseBomb: function () { },
    setWeapon: function () { }, reload: function () { }, pickupGrenade: function () { }, shake: function () { },
    hint: function () { }, teamAlive: () => 3, addMoney: function () { }, onWeaponFired: function () { },
    reset: function () { }, feed: function () { }, notify: function () { }, stop: function () { },
    startMatch: function () { }, requestLock: function () { }
  });
  if (CS.Weapons && CS.Weapons.resetPlayerLoadout) CS.Weapons.resetPlayerLoadout(actors[0], 'CT');
  return true;
}
const fakeGame = ensureFakeGame();
if (fakeGame) console.log('[harness] using FAKE CS.Game (game.js not ready/incomplete)');

/* ---------------- API conformance ---------------- */
const API = {
  'CS.Weapons': ['DEFS', 'DEF_ORDER', 'getDef', 'give', 'update', 'tryFire', 'tryReload', 'switchTo', 'drawViewmodel', 'hudInfo', 'spreadOf', 'resetPlayerLoadout'],
  'CS.Nades': ['PRICES', 'TYPES', 'give', 'select', 'hasSelected', 'throwSelected', 'update', 'draw', 'clear', 'sightBlocked', 'activeSmokes', 'fireAt', 'hudInfo'],
  'CS.AI': ['init', 'update', 'reset', 'debugInfo'],
  'CS.HUD': ['init', 'update', 'killfeed', 'notify', 'hint', 'setMenu', 'isMenuOpen', 'flash', 'hitmarker', 'setResult'],
  'CS.Audio': ['init', 'play', 'setVolume', 'getVolume', 'ambience', 'stopAll']
};
const conformance = [];
for (const ns of Object.keys(API)) {
  const obj = ns.split('.').reduce((o, k) => (o ? o[k] : undefined), sandbox);
  if (!obj) { conformance.push('MISSING namespace ' + ns); continue; }
  const miss = API[ns].filter(k => obj[k] === undefined || obj[k] === null);
  conformance.push((miss.length ? 'MISSING ' + ns + '.' + miss.join(',') : 'OK ' + ns));
}
// sound-name robustness: every documented name must not throw
const SOUNDS = ('shot_pistol shot_rifle shot_smg shot_shotgun shot_sniper shot_silenced knife_swing knife_hit reload_out reload_in reload_bolt dry_fire footstep jump land hit_flesh hit_head armor_hit impact_wall impact_dirt grenade_throw grenade_bounce pin_pull explosion flash_pop smoke_pop smoke_hiss fire_crackle bomb_beep bomb_plant bomb_planted bomb_beep_fast defuse_start defuse_done round_start round_win round_lose buy_click ui_hover ui_click whizz decoy_shot awp_zoom kill_ding headshot_ding').split(' ');
if (CS.Audio && CS.Audio.play) {
  let badSounds = [];
  for (const s of SOUNDS) { try { CS.Audio.play(s, { pos: { x: 0, y: 0, z: 0 }, volume: 0.5 }); } catch (e) { badSounds.push(s); } }
  try { CS.Audio.play('definitely_not_a_sound'); } catch (e) { badSounds.push('unknown'); }
  conformance.push(badSounds.length ? 'SOUND THROWS: ' + badSounds.join(',') : 'OK sounds (' + SOUNDS.length + ')');
}
const probes = [];
/* ---------------- cross-module API usage audit ---------------- */
const NS_FILES = { Weapons: null, Nades: null, AI: null, HUD: null, Audio: null, Engine: null, Collide: null, Particles: null, MAP: null };
const audit = [];
for (const ns of Object.keys(NS_FILES)) {
  const target = ns === 'MAP' ? CS.MAP : CS[ns];
  const used = new Set();
  for (const f of FILES) {
    const p = path.join(ROOT, 'src', f);
    if (!fs.existsSync(p)) continue;
    const txt = fs.readFileSync(p, 'utf8');
    const re = new RegExp('CS\\.' + ns + '\\.([A-Za-z_$][\\w$]*)', 'g');
    let mm2; while ((mm2 = re.exec(txt)) !== null) used.add(mm2[1]);
  }
  const missing = [...used].filter(k => !target || target[k] === undefined);
  audit.push(missing.length ? 'MISSING CS.' + ns + '.' + missing.join(',') : 'OK CS.' + ns + ' (' + used.size + ' names)');
}
const started = !!(CS.Game && CS.Game.startMatch);
if (started) guard('startMatch', () => CS.Game.startMatch());
if (started) {
  const P = CS.Game.player;
  guard('probe.money', () => { CS.Game.addMoney(P, 6000); });
  guard('probe.buy.kit', () => probes.push('buy armor_helmet: ' + JSON.stringify(CS.Game.buy(P, 'armor_helmet'))));
  guard('probe.buy.ak', () => probes.push('buy m4a4: ' + JSON.stringify(CS.Game.buy(P, 'm4a4'))));
  guard('probe.buy.nade', () => probes.push('buy he: ' + JSON.stringify(CS.Game.buy(P, 'he')) + ' ' + JSON.stringify(CS.Game.buy(P, 'flash')) + ' ' + JSON.stringify(CS.Game.buy(P, 'smoke'))));
  guard('probe.buy.oob', () => probes.push('buy outside:', JSON.stringify(CS.Game.buy(CS.Game.actors[6], 'ak47'))));
  guard('probe.loadout', () => {
    if (CS.Weapons) { }
    probes.push('player semi=' + (P.slots.secondary || '-') + ' primary=' + (P.slots.primary || '-') + ' nades=' + JSON.stringify(P.grenades));
  });
  if (CS.Nades && CS.Nades.give) {
    for (const t of ['he', 'flash', 'smoke', 'molly', 'decoy']) guard('probe.give.' + t, () => CS.Nades.give(P, t, 1));
  }
  // ---- end-to-end recoil assertion (headline feature) ----
  guard('probe.recoil', () => {
    if (!CS.Weapons || !CS.Weapons.tryFire) return;
    const rifle = P.team === 'T' ? 'ak47' : 'm4a4';
    CS.Weapons.give(P, rifle, { fullAmmo: true });
    P.yaw = 0; P.pitch = 0;
    P.vel.x = P.vel.z = 0; P.onGround = true;
    const p0 = P.pitch, y0 = P.yaw;
    let fired = 0;
    for (let s = 0; s < 12; s++) {
      if (P.weapon) { P.weapon.cooldown = 0; P.weapon.reloading = 0; P.weapon.drawTimer = 0; }
      P.intent.wantFire = true;
      if (CS.Weapons.tryFire(P)) fired++;
    }
    P.intent.wantFire = false;
    const dp = (P.pitch - p0) * 180 / Math.PI, dy2 = (P.yaw - y0) * 180 / Math.PI;
    probes.push('recoil: rifle=' + rifle + ' fired=' + fired + ' dPitch=' + dp.toFixed(2) + 'deg dYaw=' + dy2.toFixed(2) +
      'deg spread=' + CS.Weapons.spreadOf(P).toFixed(3) + ' ammo=' + (P.weapon ? P.weapon.ammo : '-'));
    if (!(fired >= 10)) probes.push('!! FAIL recoil: too few shots fired');
    if (!(dp > 2)) probes.push('!! FAIL recoil: pitch barely moved (' + dp.toFixed(2) + 'deg)');
    // recovery: simulate 1.5s of weapon update
    P.intent.wantFire = false;
    for (let s = 0; s < 90; s++) CS.Weapons.update(1 / 60);
    probes.push('recoil recovery after 1.5s: dPitch=' + ((P.pitch - p0) * 180 / Math.PI).toFixed(2) + 'deg');
  });
}

/* ---------------- simulate ---------------- */
const dt = 1 / 60;
let simTime = 0;
const stateErrors = [];
const scripted = {
  i: 0,
  apply(i, P) {
    if (!P) return;
    const inp = CS.Game.input;
    if (!inp) return;
    inp.keys = inp.keys || {};
    // walk forward/side, look around
    inp.keys['KeyW'] = i % 90 < 55;
    inp.keys['KeyA'] = i % 140 > 90;
    inp.keys['KeyD'] = i % 140 > 30 && i % 140 < 70;
    inp.keys['ShiftLeft'] = i % 200 > 150;
    inp.keys['ControlLeft'] = i % 300 > 260;
    inp.mouseDX = Math.sin(i * 0.02) * 12;
    inp.mouseDY = Math.cos(i * 0.013) * 4;
    if (i === 30) { inp.keys['Space'] = true; }
    if (i > 40 && i % 120 < 25) inp.fire = true; else inp.fire = false;
    if (i === 120 && CS.Nades && P.grenades) {
      for (const t of ['he', 'flash', 'smoke', 'molly', 'decoy']) {
        if (P.grenades[t] > 0) { CS.Nades.select(P, t); CS.Nades.throwSelected(P, false); }
      }
    }
    if (i > 200 && i % 600 === 0 && P.weapon) CS.Game.buy(P, 'ak47');
  }
};
function step(dt) {
  simTime += dt;
  if (CS.Game) CS.Game.time = simTime;
  if (CS.Game && CS.Game.tick) return CS.Game.tick(dt);
  // fallback: drive modules directly
  if (CS.Weapons) guard('weapons.update', () => CS.Weapons.update(dt));
  if (CS.Nades) guard('nades.update', () => CS.Nades.update(dt));
  if (CS.AI) guard('ai.update', () => CS.AI.update(dt));
  if (CS.Particles) CS.Particles.update(dt);
  if (CS.HUD) guard('hud.update', () => CS.HUD.update(dt));
}
const simStats = { plants: 0, defuses: 0, explosions: 0, roundEnds: 0, kills: 0, _flag: false, _lastPhase: '' };
for (let i = 0; i < FRAMES; i++) {
  const before = errors.length + stateErrors.length;
  if (started && CS.Game && CS.Game.player) guard('scripted', () => scripted.apply(i, CS.Game.player));
  guard('step', () => step(dt));
  // objective bookkeeping
  if (started && CS.Game && CS.Game.round) {
    const R = CS.Game.round;
    if (R.bombPlanted && !simStats._flag) { simStats.plants++; simStats._flag = true; }
    if (!R.bombPlanted) simStats._flag = false;
    if (R.phase === 'end' && simStats._lastPhase !== 'end') {
      simStats.roundEnds++;
      if (/拆除/.test(R.reason || '')) simStats.defuses++;
      if (/爆炸/.test(R.reason || '')) simStats.explosions++;
    }
    simStats._lastPhase = R.phase;
    for (const a of CS.Game.actors) { /* deaths count as kills (no friendly fire) */ }
  }
  if (errors.length + stateErrors.length > before + 3) break;
}
if (started && CS.Game && CS.Game.actors) simStats.kills = CS.Game.actors.reduce((s, a) => s + (a.deaths || 0), 0);
if (sandbox.__CS_BOOT_ERRORS && sandbox.__CS_BOOT_ERRORS.length) {
  console.error('[page boot errors]'); for (const e of sandbox.__CS_BOOT_ERRORS) console.error(e);
}

/* ---------------- lifecycle test: death -> spectate -> round end -> respawn ---------------- */
const life = [];
if (started && CS.Game && CS.Game.player && CS.Game.tick) {
  try {
    const P = CS.Game.player;
    // make sure we are live
    for (let i = 0; i < 900 && CS.Game.round.phase !== 'live'; i++) CS.Game.tick(1 / 60);
    CS.Game.addMoney(P, 0);
    CS.Game.damage(P, 500, { attacker: null, weaponName: 'test' });
    for (let i = 0; i < 20; i++) CS.Game.tick(1 / 60);
    life.push('death: alive=' + P.alive + ' hp=' + P.health + ' spectate=' + CS.Game.spectateId);
    if (P.alive) life.push('!! FAIL death: player still alive');
    const cam = CS.Game.getCamera();
    const finite = isFinite(cam.pos.x) && isFinite(cam.pos.z) && isFinite(cam.yaw);
    life.push('death-cam: finite=' + finite + ' pos=' + [cam.pos.x, cam.pos.y, cam.pos.z].map(v => v.toFixed(1)).join(','));
    if (!finite) life.push('!! FAIL death-cam non-finite');
    // force round end, then advance through end phase into next round
    if (CS.Game.round.phase === 'live') CS.Game.endRound('CT', 'harness');
    let guardFrames = 0;
    while (guardFrames < 900 && !(CS.Game.round.phase !== 'end' && P.alive)) { CS.Game.tick(1 / 60); guardFrames++; }
    life.push('respawn: phase=' + CS.Game.round.phase + ' alive=' + P.alive + ' round=' + CS.Game.round.num + ' frames=' + guardFrames);
    if (!P.alive) life.push('!! FAIL respawn: player never respawned');
    const cam2 = CS.Game.getCamera();
    life.push('respawn-cam finite=' + isFinite(cam2.pos.x) + ' y=' + cam2.pos.y.toFixed(2));
    // score sanity
    life.push('score after forced round: T=' + CS.Game.round.scoreT + ' CT=' + CS.Game.round.scoreCT);
    // match-over path
    CS.Game.round.scoreCT = 15;
    CS.Game.round.scoreT = 7;
    CS.Game.endRound('CT', 'harness-matchpoint');
    for (let i = 0; i < 1200 && CS.Game.state !== 'matchover'; i++) CS.Game.tick(1 / 60);
    life.push('matchover: state=' + CS.Game.state + ' score=' + CS.Game.round.scoreCT + ':' + CS.Game.round.scoreT);
    if (CS.Game.state !== 'matchover') life.push('!! FAIL matchover state=' + CS.Game.state);
    CS.Game.startMatch();
    life.push('rematch: state=' + CS.Game.state + ' score=' + CS.Game.round.scoreCT + ':' + CS.Game.round.scoreT + ' round=' + CS.Game.round.num);
    if (CS.Game.round.scoreCT !== 0 || CS.Game.round.scoreT !== 0) life.push('!! FAIL rematch did not reset score');
  } catch (e) {
    life.push('!! lifecycle threw: ' + (e && e.stack || e));
    stateErrors.push('lifecycle: ' + (e && e.stack || e));
  }
}

/* ---------------- report ---------------- */
console.log('\n=== HEADLESS REPORT ===');
console.log('loaded: ' + loaded.join(', '));
console.log('frames: ' + FRAMES + '  simTime: ' + simTime.toFixed(2) + 's');
if (CS.Game && CS.Game.actors) {
  const counts = { T: 0, CT: 0 };
  for (const a of CS.Game.actors) { if (a.team) counts[a.team]++; }
  console.log('actors: T=' + counts.T + ' CT=' + counts.CT);
  const p = CS.Game.player;
  if (p) {
    console.log('player: pos=' + [p.pos.x, p.pos.y, p.pos.z].map(v => v.toFixed(2)).join(',') +
      ' hp=' + p.health + ' alive=' + p.alive + ' weapon=' + (p.weapon ? p.weapon.id : 'none') + ' team=' + p.team);
    const finite = isFinite(p.pos.x) && isFinite(p.pos.y) && isFinite(p.pos.z);
    const inside = CS.Collide ? CS.Collide.pointSolid(p.pos.x, p.pos.y + 0.9, p.pos.z) : false;
    console.log('physics: onGround=' + p.onGround + ' finite=' + finite + ' insideSolid=' + inside + ' eye=' + (p.pos.y + p.eyeHeight).toFixed(2));
    if (!finite || inside) { stateErrors.push('physics: finite=' + finite + ' insideSolid=' + inside + ' pos=' + JSON.stringify(p.pos)); }
  }
  let bad = 0;
  for (const a of CS.Game.actors) {
    if (!isFinite(a.pos.x) || !isFinite(a.pos.y) || !isFinite(a.pos.z)) bad++;
  }
  console.log('actors with NaN pos: ' + bad);
  if (bad) stateErrors.push('NaN positions: ' + bad);
  const r = CS.Game.round;
  if (r) console.log('round: phase=' + r.phase + ' timer=' + (r.timer || 0).toFixed(1) + ' score=' + r.scoreT + ':' + r.scoreCT);
  if (VERBOSE) {
    for (const a of CS.Game.actors) {
      console.log('  ' + a.name + ' [' + a.team + (a.isBot ? '/bot' : '/P') + '] hp=' + a.health + ' alive=' + a.alive +
        ' pos=' + [a.pos.x, a.pos.y, a.pos.z].map(v => v.toFixed(1)).join(','));
    }
  }
}
if (CS.Weapons && CS.Game && CS.Game.player) {
  const wi = CS.Weapons.hudInfo(CS.Game.player);
  console.log('hudInfo: ' + JSON.stringify(wi));
}
if (CS.Nades && CS.Nades.stats) console.log('nades: ' + JSON.stringify(CS.Nades.stats));
console.log('objectives: plants=' + simStats.plants + ' defuses=' + simStats.defuses + ' explosions=' + simStats.explosions +
  ' roundEnds=' + simStats.roundEnds + ' deaths=' + simStats.kills);
if (probes.length) console.log('probes:\n  ' + probes.join('\n  '));
console.log('api:\n  ' + conformance.join('\n  '));
console.log('audit:\n  ' + audit.join('\n  '));
if (life.length) console.log('lifecycle:\n  ' + life.join('\n  '));
if (CS.AI && CS.AI.debugInfo) guard('ai.debug', () => console.log('ai: ' + JSON.stringify(CS.AI.debugInfo()).slice(0, 400)));
const allErr = errors.concat(stateErrors);
if (STRICT) {
  if (loadFailed) allErr.push('one or more game modules failed to load');
  if (fakeGame || !started || !CS.Game.player) allErr.push('real game did not start');
  for (const e of sandbox.__CS_BOOT_ERRORS || []) allErr.push('page boot: ' + e);
  for (const [label, e] of Object.entries(CS.Game._errSeen || {})) allErr.push(label + ': ' + e);
  for (const finding of conformance.concat(audit)) {
    if (!finding.startsWith('OK ')) allErr.push(finding);
  }
  for (const finding of probes.concat(life)) {
    if (finding.startsWith('!! FAIL')) allErr.push(finding);
  }
}
if (allErr.length) {
  console.error('\n!!! ' + allErr.length + ' RUNTIME ERRORS');
  for (const e of allErr.slice(0, 8)) console.error('---\n' + e);
  process.exit(2);
} else {
  console.log('\nOK: no runtime errors');
}
