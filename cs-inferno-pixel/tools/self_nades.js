/* tools/self_nades.js — standalone self-test for src/grenades.js.
   vm-loads core.js + grenades.js with a fake CS.Game / CS.Audio / CS.Engine
   and a tiny world (floor + wall), simulates every grenade type and asserts
   CONTRACT.md §7 behaviour.  No WebGL / DOM needed.
   Run: node tools/self_nades.js
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');

/* ------------------------------------------------------------------ vm env */
const sandbox = {
  console, Math, Date, JSON, Object, Array, String, Number, Boolean, Error, Map, Set, WeakMap,
  Float32Array, Uint8Array, Uint16Array, Int32Array, Float64Array, ArrayBuffer,
  parseFloat, parseInt, isNaN, isFinite, setTimeout, clearTimeout
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
const ctx = vm.createContext(sandbox);

function loadSrc(name) {
  const src = fs.readFileSync(path.join(ROOT, 'src', name), 'utf8');
  vm.runInContext(src, ctx, { filename: 'src/' + name });
}
loadSrc('core.js');
loadSrc('grenades.js');

const CS = sandbox.CS;
if (!CS || !CS.Nades) { console.error('FATAL: CS.Nades missing'); process.exit(1); }
const N = CS.Nades;

/* ------------------------------------------------------------------ fakes */
const audioCounts = {};
CS.Audio = {
  play: function (name) { audioCounts[name] = (audioCounts[name] || 0) + 1; }
};
let bills = 0, boxes = 0, beams = 0;
CS.Engine = {
  drawBillboard: function () { bills++; },
  drawBox: function () { boxes++; },
  drawBeam: function () { beams++; }
};

const explosions = [];
const flashes = [];
const damageLog = [];
let shakes = 0;
let simTime = 0;
const DT = 1 / 60;

const game = {
  time: 0,
  actors: [],
  player: null,
  damage: function (target, amount, opts) {
    damageLog.push({ target: target && target.name, amount: amount, opts: opts });
    return amount;
  },
  applyExplosion: function (pos, opts) { explosions.push({ pos: pos, opts: opts }); },
  applyFlash: function (attacker, pos, opts) { flashes.push({ attacker: attacker, pos: pos, opts: opts }); },
  shake: function () { shakes++; },
  notify: function () { }, feed: function () { }, pickupGrenade: function () { }, setWeapon: function () { }
};
CS.Game = game;

/* tiny world: 60x60 floor (top y=0) + wall at z=10 (x -15..15, y 0..2) */
CS.Collide.build([
  { x: 0, y: -0.5, z: 0, w: 60, h: 1, d: 60, color: 0x888888 },
  { x: 0, y: 1, z: 10, w: 30, h: 2, d: 0.4, color: 0x777777 }
]);

/* ------------------------------------------------------------------ helpers */
let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (detail ? '  [' + detail + ']' : '')); }
}
function count(name) { return audioCounts[name] || 0; }
function resetAll() {
  N.clear();
  CS.Particles.clear();
  game.actors.length = 0;
  explosions.length = 0;
  flashes.length = 0;
  damageLog.length = 0;
  shakes = 0;
  bills = 0; boxes = 0; beams = 0;
  for (const k in audioCounts) delete audioCounts[k];
}
function sim(seconds) {
  const frames = Math.max(1, Math.round(seconds / DT));
  for (let i = 0; i < frames; i++) {
    simTime += DT;
    game.time = simTime;
    N.update(DT);
    CS.Particles.update(DT);
  }
}
let aid = 0;
function makeActor(x, y, z, team) {
  aid++;
  return {
    id: aid, name: 'A' + aid, team: team || 'T', isBot: false,
    pos: { x: x, y: y || 0, z: z || 0 }, vel: { x: 0, y: 0, z: 0 },
    yaw: 0, pitch: 0, radius: 0.36, height: 1.75, eyeHeight: 1.62,
    crouching: false, walking: false, onGround: true,
    health: 100, armor: 0, helmet: false, alive: true, money: 800,
    weapon: null, slots: { primary: null, secondary: null, knife: true },
    grenades: { he: 0, flash: 0, smoke: 0, molly: 0, decoy: 0 },
    selectedGrenade: null, kills: 0, deaths: 0, assists: 0,
    hasBomb: false, hasKit: false, flashUntil: 0, flashStrength: 0,
    intent: {}, ai: {}
  };
}
function spawnActor(x, y, z) {
  const a = makeActor(x, y, z);
  game.actors.push(a);
  return a;
}
function throwOne(actor, type, pitch, underhand) {
  N.give(actor, type, 1);
  actor.selectedGrenade = null;
  actor.pitch = pitch || 0;
  actor.yaw = 0;
  if (!N.select(actor, type)) return { selected: false, threw: false };
  const threw = N.throwSelected(actor, !!underhand);
  return { selected: true, threw: threw };
}

/* ================================================================== TESTS */
/* ---------- 0. data / inventory ---------- */
resetAll();
ok('PRICES', N.PRICES.he === 300 && N.PRICES.flash === 200 && N.PRICES.smoke === 300 &&
  N.PRICES.molly === 400 && N.PRICES.decoy === 50);
ok('TYPES list', Array.isArray(N.TYPES) && N.TYPES.join(',') === 'he,flash,smoke,molly,decoy');
ok('NAMES', N.NAMES.he === 'HE Grenade' && N.NAMES.flash === 'Flashbang' && N.NAMES.molly === 'Molotov');
ok('stats object', N.stats && typeof N.stats.live === 'number' && typeof N.stats.smokes === 'number' &&
  typeof N.stats.fires === 'number' && typeof N.stats.decoys === 'number');

const invActor = makeActor(0, 0, 0);
N.give(invActor, 'he', 2);
ok('give stacks', invActor.grenades.he === 2);
N.give(invActor, 'he', 99);
ok('give clamps to 4', invActor.grenades.he === 4);
ok('select empty type fails', N.select(invActor, 'flash') === false);
ok('select owned type ok', N.select(invActor, 'he') === true && invActor.selectedGrenade === 'he');
ok('hasSelected', N.hasSelected(invActor) === true);
const hud = N.hudInfo(invActor);
ok('hudInfo shape', hud && hud.selected === 'he' && hud.counts.he === 4);
ok('throwSelected with nothing selected fails', N.throwSelected(makeActor(0, 0, 0), false) === false);

/* ---------- 1. decoy: physics, bounce, wall, throw sound, expiration ---------- */
resetAll();
const dec = spawnActor(-8, 0, 0);
game.player = dec;
const decThrow = throwOne(dec, 'decoy', 0, false);
ok('decoy select+throw', decThrow.selected && decThrow.threw === true);
ok('throw returns to weapon (selection cleared)', dec.selectedGrenade === null);
ok('decoy ammo decremented', dec.grenades.decoy === 0);
ok('projectile live', N.stats.live === 1 && N.activeProjectiles().length === 1);
ok('throw sounds', count('grenade_throw') > 0 && count('pin_pull') > 0);

sim(3);
let plist = N.activeProjectiles();
ok('decoy still live @3s', plist.length === 1 && plist[0].type === 'decoy');
if (plist.length) {
  const p = plist[0];
  ok('decoy settles on floor (y>=0)', p.pos.y >= 0, 'y=' + p.pos.y.toFixed(3));
  ok('decoy grounded & slow', p.onGround === true && Math.hypot(p.vel.x, p.vel.z) < 0.6,
    'y=' + p.pos.y.toFixed(3) + ' hv=' + Math.hypot(p.vel.x, p.vel.z).toFixed(3));
  ok('decoy bounced', p.bounces >= 1, 'bounces=' + p.bounces);
  ok('decoy no wall tunnel', p.pos.z < 10.0, 'z=' + p.pos.z.toFixed(2));
  ok('decoy activated', p.active === true);
}
ok('bounce sound', count('grenade_bounce') > 0);
ok('decoy fake shots', count('decoy_shot') > 0, 'decoy_shot=' + count('decoy_shot'));

sim(15);
ok('decoy expired after 15s', N.stats.decoys === 0 && N.stats.live === 0,
  'decoys=' + N.stats.decoys + ' live=' + N.stats.live);

/* ---------- 2. HE ---------- */
resetAll();
const heA = spawnActor(-8, 0, 0);
throwOne(heA, 'he', -0.15, false);
sim(2);
ok('HE applyExplosion exactly once', explosions.length === 1, 'calls=' + explosions.length);
if (explosions.length) {
  const e = explosions[0];
  ok('HE explosion params', e.opts.radius === 6.5 && e.opts.damage === 98 &&
    e.opts.weaponName === 'HE Grenade' && e.opts.attacker === heA);
  ok('HE explosion above floor', e.pos.y >= 0, 'y=' + e.pos.y.toFixed(3));
  ok('HE no wall tunnel', e.pos.z < 10.05, 'z=' + e.pos.z.toFixed(2));
}
ok('HE explosion sound', count('explosion') > 0);
ok('HE screen shake', shakes > 0);
ok('HE projectile consumed', N.stats.live === 0);

/* ---------- 3. Flash ---------- */
resetAll();
const flA = spawnActor(-8, 0, 0);
throwOne(flA, 'flash', -0.1, false);
sim(2);
ok('flash applyFlash once', flashes.length === 1, 'calls=' + flashes.length);
if (flashes.length) {
  const f = flashes[0];
  ok('flash params', f.opts.maxDuration === 3.4 && f.opts.radius === 18 && f.attacker === flA);
}
ok('flash pop sound', count('flash_pop') > 0);
ok('flash projectile consumed', N.stats.live === 0);

/* ---------- 4. Smoke: pop, radius, LOS blocking, hiss, 18s life ---------- */
resetAll();
const smA = spawnActor(15, 0, 0);
throwOne(smA, 'smoke', -1.2, false);
sim(2.5);
ok('smoke cloud exists', N.stats.smokes === 1 && N.activeSmokes().length === 1);
ok('smoke_pop sound', count('smoke_pop') > 0);
ok('smoke_hiss sound', count('smoke_hiss') > 0, 'hiss=' + count('smoke_hiss'));
let smokePos = null;
if (N.activeSmokes().length) {
  const s = N.activeSmokes()[0];
  smokePos = s.pos;
  ok('smoke radius grown to 3.2', Math.abs(s.radius - 3.2) < 0.02, 'r=' + s.radius.toFixed(3));
  ok('smoke until in future', s.until > game.time, 'until=' + s.until.toFixed(2) + ' now=' + game.time.toFixed(2));
  ok('smoke born recorded', typeof s.born === 'number' && s.pos.y >= 0);
  const cy = s.pos.y + 1.15;
  ok('sightBlocked through smoke', N.sightBlocked(
    { x: s.pos.x - 2, y: cy, z: s.pos.z },
    { x: s.pos.x + 2, y: cy, z: s.pos.z }) === true);
  ok('sightBlocked vertical through smoke', N.sightBlocked(
    { x: s.pos.x, y: s.pos.y + 0.2, z: s.pos.z },
    { x: s.pos.x, y: s.pos.y + 3.0, z: s.pos.z }) === true);
  ok('sight clear away from smoke', N.sightBlocked(
    { x: s.pos.x + 40, y: cy, z: s.pos.z },
    { x: s.pos.x + 44, y: cy, z: s.pos.z }) === false);
}
sim(18.6);
ok('smoke gone after 18s', N.stats.smokes === 0 && N.activeSmokes().length === 0,
  'smokes=' + N.stats.smokes);
if (smokePos) {
  ok('sight no longer blocked', N.sightBlocked(
    { x: smokePos.x - 2, y: smokePos.y + 1.15, z: smokePos.z },
    { x: smokePos.x + 2, y: smokePos.y + 1.15, z: smokePos.z }) === false);
}

/* ---------- 5. Molly: fire area, DPS ticks, fireAt, expiry ---------- */
resetAll();
const moA = spawnActor(20, 0, 0);
const moTarget = spawnActor(20, 0, 0.4);
game.player = moA;
throwOne(moA, 'molly', -1.45, false);
sim(2);
ok('fire area created', N.stats.fires === 1 && N.activeFires().length === 1);
ok('molly fire ignite sound', count('fire_crackle') > 0);
if (N.activeFires().length) {
  const f = N.activeFires()[0];
  ok('fire radius 3.6', f.radius === 3.6 && Math.abs(f.pos.y) < 1e-6, 'y=' + f.pos.y);
  ok('fireAt inside', N.fireAt({ x: f.pos.x, y: f.pos.y, z: f.pos.z }) === true);
  ok('fireAt outside', N.fireAt({ x: f.pos.x + 12, y: f.pos.y, z: f.pos.z }) === false);
  ok('fireAt vertically out', N.fireAt({ x: f.pos.x, y: f.pos.y + 8, z: f.pos.z }) === false);
  const ticks = damageLog.filter(function (d) {
    return d.amount === 5.5 && d.opts && d.opts.isFire === true && d.opts.weaponName === 'Molotov';
  });
  ok('molly DPS ticks ~22dps', ticks.length >= 6, 'ticks=' + ticks.length);
  const onTarget = ticks.some(function (d) { return d.target === moTarget.name; });
  ok('molly damages actor in radius', onTarget);
}
sim(6);
ok('fire expired after 7s', N.stats.fires === 0 && N.activeFires().length === 0,
  'fires=' + N.stats.fires);

/* ---------- 6. damageProjectileAt destroys decoy ---------- */
resetAll();
const ddA = spawnActor(30, 0, 0);
throwOne(ddA, 'decoy', -0.3, false);
sim(3);
ok('decoy live before damage', N.stats.decoys === 1);
let ddPos = N.activeProjectiles().length ? N.activeProjectiles()[0].pos : null;
let destroyed = 0;
if (ddPos) {
  destroyed = N.damageProjectileAt({ x: ddPos.x, y: ddPos.y, z: ddPos.z }, 2.0);
}
ok('damageProjectileAt destroys decoy', destroyed >= 1 && N.stats.decoys === 0,
  'destroyed=' + destroyed + ' decoys=' + N.stats.decoys);
ok('decoy fizzle sound', count('smoke_pop') > 0);
ok('damageProjectileAt far away = 0', N.damageProjectileAt({ x: 0, y: 0, z: 0 }, 1) === 0);

/* ---------- 7. HE blast destroys nearby decoy ---------- */
resetAll();
const blastThrower = spawnActor(50, 0, 0);
throwOne(blastThrower, 'decoy', -0.2, false);
sim(3);
ok('decoy waiting for HE blast', N.stats.decoys === 1);
throwOne(blastThrower, 'he', -0.2, false);
sim(2);
ok('HE blast consumed decoy', N.stats.decoys === 0 && N.stats.live === 0,
  'decoys=' + N.stats.decoys + ' live=' + N.stats.live);

/* ---------- 8. draw / viewmodel ---------- */
resetAll();
const drawA = spawnActor(60, 0, 0);
game.player = drawA;
throwOne(drawA, 'smoke', -1.2, false);
throwOne(drawA, 'flash', -0.6, false);
throwOne(drawA, 'decoy', -0.4, false);
sim(2);
bills = 0; boxes = 0; beams = 0;
let drawThrew = false;
try { N.draw(); } catch (e) { drawThrew = true; }
ok('draw() no exception', !drawThrew);
ok('draw() emits billboards under budget', bills > 0 && bills <= 220, 'bills=' + bills);
ok('draw() draws projectile boxes', boxes > 0, 'boxes=' + boxes);
ok('draw() no beams', beams === 0);

drawA.selectedGrenade = 'he';
boxes = 0;
let vmThrew = false;
try { N.drawViewmodel(); } catch (e) { vmThrew = true; }
ok('drawViewmodel() no exception', !vmThrew);
ok('viewmodel draws hand+grenade boxes', boxes >= 4, 'boxes=' + boxes);
drawA.selectedGrenade = null;
const boxesBefore = boxes;
N.drawViewmodel();
ok('viewmodel draws nothing when none selected', boxes === boxesBefore);

/* ---------- 9. clear() wipes state ---------- */
resetAll();
const clA = spawnActor(70, 0, 0);
throwOne(clA, 'smoke', -1.2, false);
throwOne(clA, 'molly', -1.3, false);
sim(2);
ok('state populated before clear', N.stats.live + N.stats.smokes + N.stats.fires + N.stats.decoys > 0);
N.clear();
ok('clear() wipes projectiles/smokes/fires', N.stats.live === 0 && N.stats.smokes === 0 &&
  N.stats.fires === 0 && N.stats.decoys === 0);
ok('clear() wipes sight blocking', N.sightBlocked({ x: 0, y: 1, z: 0 }, { x: 1, y: 1, z: 0 }) === false);
ok('clear() wipes fireAt', N.fireAt({ x: 0, y: 0, z: 0 }) === false);

/* ---------- 10. defensive: no CS.Game ---------- */
(function () {
  const saved = CS.Game;
  CS.Game = undefined;
  let threw = false;
  try {
    N.update(DT);
    N.draw();
    N.drawViewmodel();
    N.sightBlocked({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    N.fireAt({ x: 0, y: 0, z: 0 });
    N.hudInfo(null);
    N.throwSelected(null, false);
    N.damageProjectileAt({ x: 0, y: 0, z: 0 }, 1);
  } catch (e) { threw = true; }
  CS.Game = saved;
  ok('defensive without CS.Game', !threw);
})();

/* ------------------------------------------------------------------ report */
console.log('\n=== self_nades: ' + pass + ' passed, ' + fail + ' failed ===');
if (fail) process.exit(1);
console.log('ALL NADES TESTS PASS');
