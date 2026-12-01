/* tools/self_ai.js — standalone self-test for src/ai.js (CONTRACT.md §8).

   Loads core.js + map.js + ai.js inside a vm sandbox (fake DOM-free CS
   namespace, no browser), then runs the AI against a fake CS.Game.

   Default: uses a synthetic flat test arena (flat floor + A/B sites + nav
   grid) so the test measures the AI, not the (concurrently rewritten) map.
   With --real-map it additionally runs the same simulation against the real
   CS.MAP loaded from src/map.js (informational, printed separately).

   Asserts after 300 simulated ticks (5 s):
     1. no load / runtime exception from CS.AI.update
     2. every bot wrote finite intent numbers (moveX/moveZ/aimYaw/aimPitch, targetId)
     3. the T bomb carrier moved > 3 m toward a bombsite
     4. at least one bot reached within 3 m of a nav node that is not its spawn node
   Prints PASS / FAIL, exit code 0 / 1.

   Usage: node tools/self_ai.js [--verbose] [--real-map] */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const VERBOSE = process.argv.includes('--verbose');
const REAL_MAP = process.argv.includes('--real-map');
const TICKS = 300;
const DT = 1 / 60;

function readSrc(f) { return fs.readFileSync(path.join(ROOT, 'src', f), 'utf8'); }

/* ------------------------------ sandbox ------------------------------- */
const sandbox = {
  console, Math, Date, JSON, isFinite, isNaN, parseFloat, parseInt,
  Float32Array, Uint8Array, Uint16Array, Int32Array, Float64Array, ArrayBuffer,
  Promise, Set, Map, setTimeout, clearTimeout,
  performance: { now: () => Date.now() }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
const ctx = vm.createContext(sandbox);
const loadErrors = [];
function load(file) {
  try { vm.runInContext(readSrc(file), ctx, { filename: 'src/' + file }); }
  catch (e) { loadErrors.push('load ' + file + ': ' + (e && (e.stack || e))); }
}
load('core.js');
load('map.js');
load('ai.js');
const CS = sandbox.CS;
if (!CS) { console.error('FAIL: no CS namespace'); process.exit(1); }
if (!CS.AI) { console.error('FAIL: CS.AI missing (ai.js did not load)'); process.exit(1); }
const realMap = CS.MAP;

/* fallbacks for modules still being written concurrently */
if (!CS.Nades) {
  CS.Nades = {
    sightBlocked: function () { return false; },
    activeSmokes: function () { return []; },
    fireAt: function () { return false; },
    hasSelected: function (a) { return !!(a && a.selectedGrenade); },
    TYPES: ['he', 'flash', 'smoke', 'molly', 'decoy']
  };
}
if (!CS.Weapons) CS.Weapons = { getDef: function () { return null; } };

/* --------------------- synthetic flat test arena ---------------------- */
function makeFlatMap() {
  const solids = [{ x: 0, y: -0.5, z: 0, w: 100, h: 1, d: 100, color: 0x6f6455, collide: true }];
  const nav = { nodes: [], links: [] };
  const step = 6, lim = 24;
  for (let gx = -lim; gx <= lim; gx += step) {
    for (let gz = -lim; gz <= lim; gz += step) {
      const id = nav.nodes.length;
      nav.nodes.push({
        id, x: gx, y: 0, z: gz, cover: ((Math.abs(gx) + Math.abs(gz)) % 12 === 0) ? 1 : 0,
        site: (gx >= 18 && gz >= 18) ? 'A' : ((gx <= -18 && gz <= -18) ? 'B' : null)
      });
    }
  }
  for (let i = 0; i < nav.nodes.length; i++) {
    for (let j = i + 1; j < nav.nodes.length; j++) {
      const a = nav.nodes[i], b = nav.nodes[j];
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      if (d <= step * 1.45) nav.links.push([a.id, b.id]);
    }
  }
  const spawns = { T: [], CT: [] };
  for (let i = 0; i < 5; i++) spawns.T.push({ x: -2 + i, y: 0, z: -24, yaw: 0 });
  for (let i = 0; i < 5; i++) spawns.CT.push({ x: -2 + i, y: 0, z: 24, yaw: Math.PI });
  return {
    name: 'self_test_flat_arena',
    bounds: { min: { x: -25, y: -1, z: -25 }, max: { x: 25, y: 8, z: 25 } },
    solids, decor: [], spawns,
    sites: {
      A: { center: { x: 21, y: 0, z: 21 }, plantRadius: 4.5, label: 'A' },
      B: { center: { x: -21, y: 0, z: -21 }, plantRadius: 4.5, label: 'B' }
    },
    buyzones: { T: { center: { x: 0, y: 0, z: -24 }, radius: 9 }, CT: { center: { x: 0, y: 0, z: 24 }, radius: 9 } },
    nav,
    callouts: [{ name: 'mid', x: 0, z: 0 }],
    lights: { sun: { x: 0.5, y: 0.82, z: 0.28 }, ambient: 0.55 },
    sky: 0x1a1f2b
  };
}

/* ------------------------------- helpers ------------------------------ */
function makeWeapon(id) {
  const defs = {
    ak47: { id: 'ak47', name: 'AK-47', slot: 'primary', mag: 30, reserve: 90, auto: true, rpm: 600, spread: 0.01, damage: 36, range: 120, reload: 2.5 },
    m4a4: { id: 'm4a4', name: 'M4A4', slot: 'primary', mag: 30, reserve: 90, auto: true, rpm: 666, spread: 0.009, damage: 33, range: 120, reload: 3.1 },
    glock: { id: 'glock', name: 'Glock-18', slot: 'secondary', mag: 20, reserve: 120, auto: false, rpm: 400, spread: 0.01, damage: 30, range: 60, reload: 2.2 }
  };
  const d = defs[id] || defs.glock;
  return { id: d.id, def: d, ammo: d.mag, reserve: d.reserve, cooldown: 0, reloading: 0, shotIndex: 0, spread: 0, kick: 0, bob: 0, zoom: 0 };
}

function mkActor(id, team, isBot, pos, yaw) {
  return {
    id, name: (isBot ? 'BOT ' : 'P') + id, team, isBot,
    pos: { x: pos.x, y: pos.y || 0, z: pos.z }, vel: { x: 0, y: 0, z: 0 },
    yaw: yaw || 0, pitch: 0, radius: 0.36, height: 1.75, eyeHeight: 1.62,
    crouching: false, walking: false, onGround: true,
    health: 100, armor: 0, helmet: false, alive: true, money: 800,
    weapon: makeWeapon('ak47'), slots: { primary: 'ak47', secondary: 'glock', knife: true },
    grenades: { he: 1, flash: 1, smoke: 1, molly: 1, decoy: 0 }, selectedGrenade: null,
    kills: 0, deaths: 0, assists: 0, hasBomb: false, hasKit: false,
    flashUntil: 0, flashStrength: 0, lastShotTime: -1,
    intent: {
      moveX: 0, moveZ: 0, wantFire: false, wantReload: false, aimYaw: 0, aimPitch: 0,
      wantJump: false, wantCrouch: false, wantWalk: false, wantUse: false,
      targetId: null, wantGrenade: null, grenadeUnderhand: false, wantSlot: null
    },
    ai: {}
  };
}

/* ------------------------- one full simulation ------------------------ */
function makeStandaloneGameLegacyUnused() { /* not used */ }

function collisionSolidAt(a, x, y, z) {
  if (!CS.Collide || typeof CS.Collide.overlapAny !== 'function') return false;
  return !!CS.Collide.overlapAny(
    { x: x - a.radius, y: y + 0.02, z: z - a.radius },
    { x: x + a.radius, y: y + a.height, z: z + a.radius });
}
function moveBot(a, dx, dz) {
  const y = a.pos.y;
  if (!collisionSolidAt(a, a.pos.x + dx, y, a.pos.z + dz)) { a.pos.x += dx; a.pos.z += dz; }
  else if (!collisionSolidAt(a, a.pos.x + dx, y + 0.45, a.pos.z + dz)) { a.pos.x += dx; a.pos.z += dz; a.pos.y = y + 0.45; }
  else if (!collisionSolidAt(a, a.pos.x + dx, y, a.pos.z)) { a.pos.x += dx; }
  else if (!collisionSolidAt(a, a.pos.x, y, a.pos.z + dz)) { a.pos.z += dz; }
  if (CS.Collide && typeof CS.Collide.groundY === 'function') {
    const gy = CS.Collide.groundY(a.pos.x, a.pos.z, a.pos.y + 0.9);
    if (isFinite(gy) && gy > a.pos.y - 1.2 && gy < a.pos.y + 0.6) a.pos.y = gy;
  }
}

function dist2(ax, az, bx, bz) { return Math.hypot(ax - bx, az - bz); }

function runSim(map, label, roundNum, ticks) {
  const TICKS = ticks || 300;
  CS.MAP = map;
  if (CS.Collide && CS.Collide.build) CS.Collide.build(map.solids || []);
  const spawns = map.spawns || {};
  const tSpawns = (spawns.T && spawns.T.length) ? spawns.T : [{ x: 0, y: 0, z: -18, yaw: 0 }];
  const ctSpawns = (spawns.CT && spawns.CT.length) ? spawns.CT : [{ x: 0, y: 0, z: 18, yaw: Math.PI }];
  const actors = [];
  for (let i = 0; i < 5; i++) {
    const sp = tSpawns[i % tSpawns.length];
    const a = mkActor(100 + i, 'T', true, { x: sp.x, y: sp.y || 0, z: sp.z }, sp.yaw || 0);
    a.hasBomb = (i === 0);
    actors.push(a);
  }
  for (let i = 0; i < 5; i++) {
    const sp = ctSpawns[i % ctSpawns.length];
    actors.push(mkActor(200 + i, 'CT', i !== 0, { x: sp.x, y: sp.y || 0, z: sp.z }, sp.yaw || 0));
  }
  const player = actors[5];
  const Game = {
    actors, player, time: 120, difficulty: 2, input: {},
    round: { phase: 'live', timer: 115, num: roundNum, scoreT: 0, scoreCT: 0, bombPlanted: false, bombTimer: 0, winner: null },
    bombPos: null,
    bombInfo: function () {
      return { planted: !!Game.round.bombPlanted, pos: Game.bombPos, carried: actors.some(a => a.alive && a.hasBomb) };
    },
    plantBomb: function (a) {
      Game.round.bombPlanted = true;
      Game.bombPos = { x: a.pos.x, y: a.pos.y, z: a.pos.z };
      a.hasBomb = false;
    },
    defuseBomb: function () { Game.round.bombPlanted = false; },
    damage: function () { return 0; },
    raycastActors: function () { return null; },
    raycastAll: function () { return null; },
    applyExplosion: function () { }, applyFlash: function () { },
    setWeapon: function () { }, reload: function () { }, pickupGrenade: function () { },
    shake: function () { }, hint: function () { },
    teamAlive: function (t) { return actors.filter(a => a.team === t && a.alive).length; },
    addMoney: function () { }, onWeaponFired: function () { }, feed: function () { },
    notify: function () { }, reset: function () { }, startMatch: function () { },
    buy: function () { return { ok: false }; }, canBuy: function () { return false; }
  };
  CS.Game = Game;
  const nav = map.nav;
  const siteKeys = map.sites ? Object.keys(map.sites) : [];
  /* objective tracking (emulates game.js plant/defuse timing) */
  let plantProgress = 0, defuseProgress = 0;
  let everPlanted = false, everDefused = false;
  let plantTick = -1, defuseTick = -1, defuseTouch = false;
  let carrierStartPos = null;

  function tick(dt) {
    Game.time += dt;
    CS.AI.update(dt);
    for (const a of actors) {
      if (!a.alive) continue;
      const it = a.intent;
      if (isFinite(it.aimYaw)) a.yaw = it.aimYaw;
      if (isFinite(it.aimPitch)) a.pitch = it.aimPitch;
      let mx = it.moveX, mz = it.moveZ;
      const l = Math.hypot(mx, mz);
      if (l > 1) { mx /= l; mz /= l; }
      a.vel.x = 0; a.vel.z = 0;
      if (l > 1e-4) {
        const spd = (it.wantWalk ? 2.4 : 5.4) * (it.wantCrouch ? 0.55 : 1);
        moveBot(a, mx * spd * dt, mz * spd * dt);
        a.vel.x = mx * spd; a.vel.z = mz * spd;
      }
      if (it.wantFire && a.weapon) { a.weapon.shotIndex = (a.weapon.shotIndex || 0) + 1; a.lastShotTime = Game.time; }
      if (it.wantReload && a.weapon && !a.weapon.reloading && a.weapon.reserve > 0 && a.weapon.ammo < a.weapon.def.mag) {
        a.weapon.ammo = a.weapon.def.mag;
      }
      if (it.wantGrenade && a.grenades && a.grenades[it.wantGrenade] > 0) {
        a.grenades[it.wantGrenade]--;
        a.selectedGrenade = it.wantGrenade;
      }
    }
    /* ---- bomb plant (3.2 s hold on site, velocity < 1.2 like game.js) ---- */
    if (!Game.round.bombPlanted) {
      let planter = null;
      for (const a of actors) {
        if (!a.alive || a.team !== 'T' || !a.hasBomb || !a.intent.wantUse) continue;
        if (a.vel && Math.hypot(a.vel.x, a.vel.z) > 1.2) continue;
        for (const k in map.sites) {
          const c = map.sites[k].center;
          if (dist2(a.pos.x, a.pos.z, c.x, c.z) <= (map.sites[k].plantRadius || 4.5)) { planter = a; break; }
        }
        if (planter) break;
      }
      if (planter) {
        plantProgress += dt / 3.2;
        if (plantProgress >= 1) {
          plantProgress = 0;
          everPlanted = true;
          plantTick = Game.time;
          Game.plantBomb(planter);
        }
      } else plantProgress = 0;
    }
    /* ---- bomb defuse (10 s hold within 1.7 m, like game.js) ---- */
    if (Game.round.bombPlanted && Game.bombPos) {
      let def = null;
      for (const a of actors) {
        if (!a.alive || a.team !== 'CT') continue;
        if (dist2(a.pos.x, a.pos.z, Game.bombPos.x, Game.bombPos.z) < 1.7 && a.intent.wantUse) { def = a; defuseTouch = true; break; }
      }
      if (def) {
        defuseProgress += dt / 10;
        if (defuseProgress >= 1) {
          defuseProgress = 0;
          everDefused = true;
          defuseTick = Game.time;
          Game.round.bombPlanted = false;
          Game.bombPos = null;
        }
      } else defuseProgress = 0;
    }
  }

  const bots = actors.filter(a => a.isBot);
  const carrier = actors.find(a => a.hasBomb);
  carrierStartPos = carrier ? { x: carrier.pos.x, z: carrier.pos.z } : null;
  function nearestSiteDist(x, z) {
    let best = Infinity;
    for (const k of siteKeys) {
      const c = map.sites[k].center;
      best = Math.min(best, dist2(x, z, c.x, c.z));
    }
    return best;
  }
  function nearestNodeIdx(x, z) {
    if (!nav || !nav.nodes) return -1;
    let best = -1, bd = Infinity;
    nav.nodes.forEach((n, i) => {
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  const spawnNode = {};
  for (const a of bots) spawnNode[a.id] = nearestNodeIdx(a.pos.x, a.pos.z);

  /* reset AI for this round; fail loudly if reset throws */
  let updateErrors = 0, firstError = null;
  try { CS.AI.init(2); CS.AI.reset(); }
  catch (e) { updateErrors++; firstError = 'init/reset: ' + (e && (e.stack || e)); }

  /* the AI decides which site the carrier is attacking — measure against it */
  const carrierPlanSite = (carrier && carrier.ai && carrier.ai.site && map.sites && map.sites[carrier.ai.site]) ? carrier.ai.site : null;
  const carrierStart = carrier
    ? (carrierPlanSite
      ? dist2(carrier.pos.x, carrier.pos.z, map.sites[carrierPlanSite].center.x, map.sites[carrierPlanSite].center.z)
      : nearestSiteDist(carrier.pos.x, carrier.pos.z))
    : 0;

  const badIntents = [];
  function checkIntents(tag) {
    for (const a of actors) {
      const it = a.intent;
      const fields = ['moveX', 'moveZ', 'aimYaw', 'aimPitch'];
      for (const f of fields) {
        const v = it[f];
        if (typeof v !== 'number' || !isFinite(v)) if (badIntents.length < 12) badIntents.push('tick ' + tag + ' ' + a.name + '.' + f + '=' + v);
      }
      if (it.targetId !== null && typeof it.targetId !== 'number') if (badIntents.length < 12) badIntents.push('tick ' + tag + ' ' + a.name + '.targetId=' + it.targetId);
    }
  }
  for (let i = 0; i < TICKS; i++) {
    try { tick(DT); }
    catch (e) { updateErrors++; if (!firstError) firstError = 'tick ' + i + ': ' + (e && (e.stack || e)); if (updateErrors > 3) break; }
    checkIntents(i);
    if (process.argv.includes('--trace') && i < 24) {
      const c = carrier, cs = c && c.ai, ci = c && c.intent;
      if (c) {
        console.log('[' + label + '] t' + i + ' pos=' + c.pos.x.toFixed(2) + ',' + c.pos.z.toFixed(2) +
          ' mv=' + (ci ? ci.moveX.toFixed(2) + ',' + ci.moveZ.toFixed(2) : '?') +
          ' mode=' + (cs ? cs.mode : '?') + ' pathI=' + (cs ? cs.pathI + '/' + (cs.path ? cs.path.length : 0) : '?') +
          ' tgt=' + (cs ? cs.targetId : '?') + ' aware=' + (cs ? cs.aware.toFixed(2) : '?') +
          ' los=' + (cs ? cs.hasLOS : '?') + ' fight=' + (cs ? cs.fight : '?') +
          ' use=' + (cs ? cs.wantUseNow : '?') + ' retreat=' + (cs ? cs.retreating : '?') +
          ' blind=' + (cs ? cs.blindNow : '?') + ' jump=' + (ci ? ci.wantJump : '?'));
      }
    }
    if (updateErrors > 3) break;
  }
  const carrierEnd = carrier
    ? (carrierPlanSite
      ? dist2(carrier.pos.x, carrier.pos.z, map.sites[carrierPlanSite].center.x, map.sites[carrierPlanSite].center.z)
      : nearestSiteDist(carrier.pos.x, carrier.pos.z))
    : 0;
  const carrierGain = carrierStart - carrierEnd;
  const carrierTravel = (carrier && carrierStartPos)
    ? dist2(carrier.pos.x, carrier.pos.z, carrierStartPos.x, carrierStartPos.z) : 0;
  const cai = carrier && carrier.ai || {};
  const carrierGoalIsSite = !!(carrierPlanSite && (cai.mode === 'goto-plant' || cai.mode === 'plant' || cai.mode === 'pickup' || everPlanted));
  const reachedNode = bots.some(a => {
    const bi = nearestNodeIdx(a.pos.x, a.pos.z);
    if (bi < 0) return false;
    const n = nav.nodes[bi];
    const d = Math.hypot(n.x - a.pos.x, n.z - a.pos.z);
    return d <= 3 && bi !== spawnNode[a.id];
  });
  const dbg = CS.AI.debugInfo ? CS.AI.debugInfo() : null;
  const moved = bots.filter(a => {
    const s = a.ai || {};
    return Math.hypot(a.pos.x - (s.spawnX === undefined ? a.pos.x : s.spawnX),
                      a.pos.z - (s.spawnZ === undefined ? a.pos.z : s.spawnZ)) > 1;
  }).length;
  return {
    label, mapName: map.name || '?', navNodes: nav && nav.nodes ? nav.nodes.length : 0,
    bots: bots.length, carrierStart, carrierEnd, carrierGain, carrierTravel, carrierGoalIsSite,
    reachedNode, moved,
    updateErrors, firstError, badIntents, debug: dbg,
    planted: !!(CS.Game && CS.Game.round && CS.Game.round.bombPlanted),
    everPlanted, plantTick, everDefused, defuseTouch, defuseTick,
    ticks: TICKS
  };
}

function printResult(r, verbose) {
  console.log('\n--- ' + r.label + ' :: ' + r.mapName + ' (nav ' + r.navNodes + ' nodes, ' +
    r.ticks + ' ticks = ' + (r.ticks / 60).toFixed(1) + 's) ---');
  console.log('bots: ' + r.bots + '  updateErrors: ' + r.updateErrors);
  if (r.firstError) console.log('first error: ' + r.firstError);
  console.log('carrier dist-to-target-site: ' + r.carrierStart.toFixed(2) + ' -> ' + r.carrierEnd.toFixed(2) +
    '  (gain ' + r.carrierGain.toFixed(2) + ' m, travelled ' + r.carrierTravel.toFixed(2) + ' m, goalIsSite=' + r.carrierGoalIsSite + ')');
  console.log('non-spawn nav node reached (<=3m): ' + r.reachedNode + '   bots that moved >1m: ' + r.moved + '/' + r.bots);
  if (r.everPlanted || r.everDefused || r.defuseTouch) {
    console.log('objectives: bombPlanted=' + r.everPlanted + (r.plantTick >= 0 ? ' @' + r.plantTick.toFixed(1) + 's' : '') +
      '  CT-defuse-touched=' + r.defuseTouch + '  defused=' + r.everDefused +
      (r.defuseTick >= 0 ? ' @' + r.defuseTick.toFixed(1) + 's' : ''));
  }
  if (r.badIntents && r.badIntents.length) {
    console.log('bad intents:');
    for (const b of r.badIntents) console.log('  ' + b);
  }
  if (verbose && r.debug) {
    console.log('debugInfo: bots=' + r.debug.bots + ' alive=' + r.debug.alive + ' nav=' + r.debug.nav +
      ' stats=' + JSON.stringify(r.debug.stats || {}));
    for (const s of r.debug.states) console.log('  ' + JSON.stringify(s));
  }
  const carrierOk = r.carrierGain > 3 || (r.carrierTravel > 3 && r.carrierGoalIsSite);
  const checks = [
    ['CS.AI.update never threw', r.updateErrors === 0],
    ['all bot intent numbers finite', r.badIntents.length === 0],
    ['T bomb carrier advanced >3m toward a site', carrierOk],
    ['a bot reached a non-spawn nav node (<=3m)', r.reachedNode]
  ];
  let pass = true;
  for (const [name, ok] of checks) {
    console.log((ok ? 'PASS  ' : 'FAIL  ') + name);
    if (!ok) pass = false;
  }
  return pass;
}

/* -------------------------------- main -------------------------------- */
console.log('=== AI SELF TEST (src/ai.js, CONTRACT §8) ===');
if (loadErrors.length) { for (const e of loadErrors) console.log(e); console.log('\nFAIL'); process.exit(1); }

const flat = runSim(makeFlatMap(), 'synthetic flat arena', 1, 300);
const flatPass = printResult(flat, VERBOSE);

if (REAL_MAP && realMap && realMap.nav && realMap.nav.nodes && realMap.nav.nodes.length) {
  const realTicks = process.argv.includes('--long') ? 6000 : 1800;
  const real = runSim(realMap, 'real src/map.js (' + (realTicks / 60) + 's objective run)', 2, realTicks);
  printResult(real, VERBOSE);
  console.log('(real-map section is informational; required assertions run on the synthetic arena)');
}

const pass = flatPass;
console.log('\n' + (pass ? 'PASS' : 'FAIL'));
process.exit(pass ? 0 : 1);
