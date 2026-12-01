/* tools/self_weapons.js — standalone validation for src/weapons.js.
   Loads core.js + weapons.js in a vm with a fake CS.Game (no WebGL/DOM needed).
   Usage: node tools/self_weapons.js            */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('PASS  ' + label); }
  else { fail++; failures.push(label + (extra ? '  [' + extra + ']' : '')); console.log('FAIL  ' + label + (extra ? '  [' + extra + ']' : '')); }
}
function near(a, b, eps, label) { ok(Math.abs(a - b) <= eps, label, 'got ' + a + ' want ' + b + ' +-' + eps); }

/* ---------------- sandbox ---------------- */
const sandbox = {
  Math, Date, JSON, Object, Array, String, Number, Boolean, Error, Map, Set, WeakMap,
  Float32Array, Uint8Array, Uint16Array, Int32Array, Float64Array, ArrayBuffer,
  parseFloat, parseInt, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
  setTimeout: () => 0, clearTimeout: () => { }
};
sandbox.console = {
  log: console.log,
  warn: console.warn,
  error: function () { module.exports._errors = (module.exports._errors || 0) + 1; console.error.apply(console, arguments); }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
sandbox.devicePixelRatio = 1;
sandbox.innerWidth = 1280; sandbox.innerHeight = 720;
sandbox.requestAnimationFrame = () => 0;
sandbox.document = {
  createElement: () => ({ style: {}, getContext: () => null, appendChild() { }, addEventListener() { } }),
  getElementById: () => null, addEventListener() { }, querySelector: () => null
};

const ctx = vm.createContext(sandbox);
function load(rel) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });
}
load('src/core.js');
load('src/weapons.js');
const CS = sandbox.CS;
const W = CS.Weapons;

/* ---------------- fake game ---------------- */
let raycastMode = 'none';   // none => miss ; 'actor' ; 'world'
let raycastHit = null;      // actor to hit when mode==='actor'
let raycastDist = 10;
let raycastHead = false;
let raycastLog = [];
let damageLog = [];
let firedCount = 0;
let shakeMax = 0;

function mkActor(id, team, isBot) {
  return {
    id: id, name: 'A' + id, team: team, isBot: !!isBot,
    pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 },
    yaw: 0, pitch: 0, radius: 0.36, height: 1.75, eyeHeight: 1.62,
    crouching: false, walking: false, onGround: true,
    health: 100, armor: 0, helmet: false, alive: true, money: 800,
    weapon: null, slots: { primary: null, secondary: null, knife: true },
    grenades: { he: 0, flash: 0, smoke: 0, molly: 0, decoy: 0 }, selectedGrenade: null,
    kills: 0, deaths: 0, assists: 0, hasBomb: false, hasKit: false,
    flashUntil: 0, flashStrength: 0,
    intent: { moveX: 0, moveZ: 0, wantFire: false, wantReload: false, aimYaw: 0, aimPitch: 0, wantJump: false, wantCrouch: false, wantWalk: false, wantUse: false, targetId: null, wantGrenade: null, grenadeUnderhand: false },
    ai: {}
  };
}

const actors = [mkActor(0, 'CT', false), mkActor(1, 'T', true), mkActor(2, 'T', true)];
const player = actors[0];

const fakeGame = {
  time: 0, actors: actors, player: player, difficulty: 2,
  round: { phase: 'live', timer: 100, num: 1, scoreT: 0, scoreCT: 0, bombPlanted: false, bombTimer: 0, winner: null },
  shake: function (n) { if (n > shakeMax) shakeMax = n; },
  damage: function (target, amount, opts) {
    damageLog.push({ target: target, amount: amount, opts: opts || {} });
    if (target && target.alive) target.health -= amount;
    return amount;
  },
  raycastAll: function (origin, dir, maxDist, ignore) {
    raycastLog.push({
      origin: { x: origin.x, y: origin.y, z: origin.z },
      dir: { x: dir.x, y: dir.y, z: dir.z },
      maxDist: maxDist
    });
    if (raycastMode === 'actor' && raycastHit) {
      return {
        type: 'actor', actor: raycastHit, headshot: raycastHead, dist: raycastDist,
        point: { x: origin.x + dir.x * raycastDist, y: origin.y + dir.y * raycastDist, z: origin.z + dir.z * raycastDist },
        normal: { x: -dir.x, y: -dir.y, z: -dir.z }
      };
    }
    if (raycastMode === 'world') {
      return {
        type: 'world', dist: raycastDist,
        point: { x: origin.x + dir.x * raycastDist, y: origin.y + dir.y * raycastDist, z: origin.z + dir.z * raycastDist },
        normal: { x: 0, y: 1, z: 0 }
      };
    }
    return null;
  },
  onWeaponFired: function () { firedCount++; },
  addMoney: function () { }, feed: function () { }, notify: function () { },
  setWeapon: function () { }, reload: function () { }, hint: function () { },
  teamAlive: function () { return 3; }
};
CS.Game = fakeGame;

function resetGame() {
  fakeGame.time = 0;
  for (let i = 0; i < actors.length; i++) {
    const a = actors[i];
    a.pos = { x: 0, y: 0, z: 0 };
    a.vel = { x: 0, y: 0, z: 0 };
    a.yaw = 0; a.pitch = 0;
    a.health = 100; a.armor = 0; a.alive = true;
    a.crouching = false; a.walking = false; a.onGround = true;
    a.weapon = null;
    a.slots = { primary: null, secondary: null, knife: true };
    a.ai = {};
    for (const k in a.intent) a.intent[k] = (k === 'targetId' || k === 'wantGrenade') ? null : false;
    a.intent.moveX = 0; a.intent.moveZ = 0; a.intent.aimYaw = 0; a.intent.aimPitch = 0;
    a._fireHeld = false;
  }
  raycastMode = 'none'; raycastHit = null; raycastDist = 10; raycastHead = false;
  raycastLog = []; damageLog = []; firedCount = 0; shakeMax = 0;
}
function equip(a, id) {
  const w = W.give(a, id, { fullAmmo: true, draw: false });
  if (w) { w.drawTimer = 0; w.cooldown = 0; }
  return w;
}
function step(n, dt) {
  dt = dt || 1 / 60;
  for (let i = 0; i < n; i++) { fakeGame.time += dt; W.update(dt); }
}

/* ==================================================================
   PREVIEW MODE — offline viewmodel projector.
     node tools/self_weapons.js --preview glock,ak47,awp,knife
   Runs the REAL CS.Weapons.drawViewmodel() with a captured drawBox, then
   projects every box through the SAME viewmodel camera core.js uses
   (fov 62, aspect 320/180, identity view), rasterises it with a z-buffer
   and writes a contact sheet to tools/wtest.png.  Lets us QA placement /
   proportions without a GL browser.
   ================================================================== */
function renderPreview(ids) {
  const CW = 320, CH = 180, SCALE = 2;
  const cols = ids.length > 1 ? 2 : 1;
  const rows = Math.ceil(ids.length / cols);
  const OW = CW * SCALE * cols, OH = CH * SCALE * rows;
  const out = Buffer.alloc(OW * OH * 3, 24);

  const draws = [];
  CS.Engine.gl = {};
  CS.Engine.drawBox = function (x, y, z, sx, sy, sz, color, opts) {
    opts = opts || {};
    draws.push({
      x: x, y: y, z: z, sx: sx, sy: sy, sz: sz, color: color,
      rx: opts.rotX || 0, ry: opts.rotY || 0, em: !!opts.emissive
    });
  };
  CS.Game.actors = [player];
  CS.Game.player = player;

  const FOV = 62 * Math.PI / 180;
  const f = 1 / Math.tan(FOV / 2);
  const aspect = CW / CH;
  const L = (function () {
    const v = [0.5, 0.82, 0.28], l = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
  })();
  const QUADS = [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]];

  for (let ci = 0; ci < ids.length; ci++) {
    resetGame();
    CS.Game.player = player;
    player.team = 'CT'; player.pos = { x: 0, y: 0, z: 0 }; player.vel = { x: 0, y: 0, z: 0 };
    player.onGround = true; player.crouching = false; player.walking = false;
    const w = W.give(player, ids[ci], { fullAmmo: true });
    if (w) {
      w.drawTimer = 0; w.kick = 0; w.bobPhase = 0; w.swayX = 0; w.swayY = 0;
      w.zoom = 0; w.zoomTarget = 0; w.muzzleT = 0; w.ejectT = 0; w.swingT = 0;
      w.pumpT = 0; w.reloading = 0;
    }
    draws.length = 0;
    W.drawViewmodel();

    const ox = (ci % cols) * CW * SCALE, oy = Math.floor(ci / cols) * CH * SCALE;
    const cell = new Uint8Array(CW * CH * 3);
    const zbuf = new Float32Array(CW * CH);
    zbuf.fill(1e9);
    /* neutral scene background with horizon */
    for (let y = 0; y < CH; y++) {
      for (let x = 0; x < CW; x++) {
        const t = y / CH;
        let c;
        if (t < 0.46) c = [104, 138, 168];
        else if (t < 0.50) c = [120, 116, 96];
        else if (t < 0.54) c = [72, 84, 92];
        else c = [66, 76, 84];
        const i = (y * CW + x) * 3;
        cell[i] = c[0]; cell[i + 1] = c[1]; cell[i + 2] = c[2];
      }
    }

    /* build + shade faces from the captured boxes */
    const faces = [];
    for (let bi = 0; bi < draws.length; bi++) {
      const b = draws[bi];
      const c = Math.cos(b.ry), s = Math.sin(b.ry);
      const m0 = c * b.sx, m2 = -s * b.sx;
      let m1 = 0, m4 = 0, m5 = b.sy, m6 = 0, m8 = s * b.sz, m9 = 0, m10 = c * b.sz;
      if (b.rx) {
        const cxr = Math.cos(b.rx), sxr = Math.sin(b.rx);
        m1 = 0;
        m4 = s * sxr * b.sy; m5 = cxr * b.sy; m6 = c * sxr * b.sy;
        m8 = -s * cxr * b.sz; m9 = -sxr * b.sz; m10 = -c * cxr * b.sz;
      }
      const cs = [];
      for (let k = 0; k < 8; k++) {
        const lx = (k & 1) ? 0.5 : -0.5, ly = (k & 2) ? 0.5 : -0.5, lz = (k & 4) ? 0.5 : -0.5;
        cs.push({
          x: m0 * lx + m4 * ly + m8 * lz + b.x,
          y: m1 * lx + m5 * ly + m9 * lz + b.y,
          z: m2 * lx + m6 * ly + m10 * lz + b.z
        });
      }
      const col = [((b.color >> 16) & 255), ((b.color >> 8) & 255), (b.color & 255)];
      for (let q = 0; q < 6; q++) {
        const Q = QUADS[q];
        const a = cs[Q[0]], bb = cs[Q[1]], cc = cs[Q[2]], dd = cs[Q[3]];
        /* normal from quad geometry, oriented outward from box centre */
        const ux = bb.x - a.x, uy = bb.y - a.y, uz = bb.z - a.z;
        const vx = cc.x - a.x, vy = cc.y - a.y, vz = cc.z - a.z;
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const qcx = (a.x + bb.x + cc.x + dd.x) / 4, qcy = (a.y + bb.y + cc.y + dd.y) / 4, qcz = (a.z + bb.z + cc.z + dd.z) / 4;
        if (nx * (qcx - b.x) + ny * (qcy - b.y) + nz * (qcz - b.z) < 0) { nx = -nx; ny = -ny; nz = -nz; }
        /* backface cull: face visible when normal points towards the camera at origin */
        if (nx * qcx + ny * qcy + nz * qcz >= 0) continue;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        let lit = b.em ? 1.12 : (0.6 + 0.45 * Math.max(0, nx * L[0] + ny * L[1] + nz * L[2]));
        const shade = [col[0] * lit, col[1] * lit, col[2] * lit];
        const P = [];
        let skip = false;
        for (let k = 0; k < 4; k++) {
          const p = cs[Q[k]];
          const pz = -p.z;
          if (pz < 0.03) { skip = true; break; }
          const ndcX = (f / aspect) * p.x / pz;
          const ndcY = f * p.y / pz;
          P.push({ x: (ndcX * 0.5 + 0.5) * CW, y: (1 - (ndcY * 0.5 + 0.5)) * CH, z: pz });
        }
        if (skip) continue;
        faces.push({ P: P, c: shade });
      }
    }
    faces.sort(function (p, q) { return q.P[0].z - p.P[0].z; });
    /* rasterise (two triangles per quad) */
    function tri(A, B, C, shade) {
      const d = (B.y - C.y) * (A.x - C.x) + (C.x - B.x) * (A.y - C.y);
      if (Math.abs(d) < 1e-9) return;
      let minx = Math.max(0, Math.floor(Math.min(A.x, B.x, C.x)));
      let maxx = Math.min(CW - 1, Math.ceil(Math.max(A.x, B.x, C.x)));
      let miny = Math.max(0, Math.floor(Math.min(A.y, B.y, C.y)));
      let maxy = Math.min(CH - 1, Math.ceil(Math.max(A.y, B.y, C.y)));
      for (let y = miny; y <= maxy; y++) {
        for (let x = minx; x <= maxx; x++) {
          const px = x + 0.5, py = y + 0.5;
          const l1 = ((B.y - C.y) * (px - C.x) + (C.x - B.x) * (py - C.y)) / d;
          const l2 = ((C.y - A.y) * (px - C.x) + (A.x - C.x) * (py - C.y)) / d;
          const l3 = 1 - l1 - l2;
          if (l1 < -0.002 || l2 < -0.002 || l3 < -0.002) continue;
          const z = l1 * A.z + l2 * B.z + l3 * C.z;
          const idx = y * CW + x;
          if (z < zbuf[idx]) {
            zbuf[idx] = z;
            const o = idx * 3;
            cell[o] = Math.min(255, shade[0]); cell[o + 1] = Math.min(255, shade[1]); cell[o + 2] = Math.min(255, shade[2]);
          }
        }
      }
    }
    for (let fi = 0; fi < faces.length; fi++) {
      const P = faces[fi].P, c = faces[fi].c;
      tri(P[0], P[1], P[2], c);
      tri(P[0], P[2], P[3], c);
    }

    /* blit cell -> output (nearest x2) with 1px grid border */
    for (let y = 0; y < CH * SCALE; y++) {
      for (let x = 0; x < CW * SCALE; x++) {
        const sx = ox + x, sy = oy + y;
        const di = (sy * OW + sx) * 3;
        if (x === 0 || y === 0 || x === CW * SCALE - 1 || y === CH * SCALE - 1) {
          out[di] = 20; out[di + 1] = 22; out[di + 2] = 26;
        } else {
          const si = ((Math.floor(y / SCALE)) * CW + Math.floor(x / SCALE)) * 3;
          out[di] = cell[si]; out[di + 1] = cell[si + 1]; out[di + 2] = cell[si + 2];
        }
      }
    }
    /* crosshair (1px) at the centre of every cell */
    const ccx = ox + CW, ccy = oy + CH;
    for (let k = -6; k <= 6; k++) {
      if (Math.abs(k) < 2) continue;
      [[ccx + k, ccy], [ccx, ccy + k]].forEach(function (p) {
        if (p[0] <= ox || p[0] >= ox + CW * SCALE || p[1] <= oy || p[1] >= oy + CH * SCALE) return;
        const di = (p[1] * OW + p[0]) * 3;
        out[di] = 235; out[di + 1] = 250; out[di + 2] = 220;
      });
    }
  }

  /* minimal PNG writer (RGB8, no deps) */
  const zlib = require('zlib');
  function crc32(buf) {
    let c = ~0;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
    }
    return (~c) >>> 0;
  }
  function u32(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0, 0); return b; }
  function chunk(type, data) {
    const t = Buffer.from(type, 'ascii');
    return Buffer.concat([u32(data.length), t, data, u32(crc32(Buffer.concat([t, data])))]);
  }
  const IHDR = Buffer.alloc(13);
  IHDR.writeUInt32BE(OW, 0); IHDR.writeUInt32BE(OH, 4);
  IHDR[8] = 8; IHDR[9] = 2; IHDR[10] = 0; IHDR[11] = 0; IHDR[12] = 0;
  const raw = Buffer.alloc((OW * 3 + 1) * OH);
  for (let y = 0; y < OH; y++) out.copy(raw, y * (OW * 3 + 1) + 1, y * OW * 3, (y + 1) * OW * 3);
  const idat = zlib.deflateSync(raw, { level: 6 });
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', IHDR), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))
  ]);
  const outPath = path.join(ROOT, 'tools/wtest.png');
  fs.writeFileSync(outPath, png);
  console.log('preview -> ' + outPath + '  (' + ids.join(', ') + ', ' + OW + 'x' + OH + ')');
}
if (process.argv.indexOf('--preview') >= 0) {
  const pi = process.argv.indexOf('--preview');
  const spec = process.argv[pi + 1] || 'glock,ak47,awp,knife';
  renderPreview(spec.split(','));
  process.exit(0);
}

/* ==================================================================
   1. DEFS / API surface
   ================================================================== */
console.log('\n--- 1. DEFS / API surface ---');
const IDS = ['knife', 'glock', 'usp', 'p250', 'deagle', 'mp9', 'mac10', 'nova', 'ak47', 'm4a4', 'awp'];
const REQUIRED = ['id', 'name', 'slot', 'price', 'damage', 'rpm', 'auto', 'mag', 'reserve',
  'reloadTime', 'drawTime', 'spread', 'spreadMoving', 'spreadJump', 'spreadCrouchMult',
  'recoil', 'armorPen', 'rangeFalloff', 'pellets', 'hsMult', 'moveSpeedMult', 'killReward', 'buyCategory'];
let defsOk = true, missing = [];
for (const id of IDS) {
  const d = W.getDef(id);
  if (!d) { defsOk = false; missing.push(id + '(missing)'); continue; }
  for (const f of REQUIRED) {
    if (d[f] === undefined) { defsOk = false; missing.push(id + '.' + f); }
  }
  if (!Array.isArray(d.recoil) || d.recoil.length < 1) { defsOk = false; missing.push(id + '.recoil[]'); }
  if (!(d.rangeFalloff && d.rangeFalloff.start < d.rangeFalloff.end && d.rangeFalloff.minMult >= 0)) {
    defsOk = false; missing.push(id + '.rangeFalloff'); }
  if (!(d.hsMult >= 3.5 && d.hsMult <= 4.0)) { defsOk = false; missing.push(id + '.hsMult=' + d.hsMult); }
  if (['primary', 'secondary', 'knife'].indexOf(d.slot) < 0) { defsOk = false; missing.push(id + '.slot'); }
  if (!(d.rpm > 0)) { defsOk = false; missing.push(id + '.rpm'); }
}
ok(defsOk, 'all 11 weapon defs complete', missing.join(','));
ok(W.DEF_ORDER.length === 10 && W.DEF_ORDER.every(id => !!W.DEFS[id]), 'DEF_ORDER has 10 valid entries');
ok(W.getDef('ak47') === W.DEFS.ak47, 'getDef(ak47)');
ok(W.getDef('nope') === null, 'getDef(unknown) === null');
ok(W.DEFS.ak47.auto === true && W.DEFS.awp.auto === false && W.DEFS.glock.auto === false, 'auto flags');
ok(W.DEFS.awp.zoom === 40, 'AWP zoom fov = 40');
ok(W.DEFS.nova.pellets === 8, 'Nova has 8 pellets');
ok(W.killRewardOf('awp') === 600 && W.killRewardOf('knife') === 900 && W.killRewardOf('ak47') === 300 && W.killRewardOf('mp9') === 600, 'kill rewards');
ok(W.DEFS.awp.moveSpeedMult < W.DEFS.ak47.moveSpeedMult && W.DEFS.awp.moveSpeedMult < 1, 'AWP moves slower');
ok(W.DEFS.ak47.recoil[0][0] > 0.01 && W.DEFS.m4a4.recoil[0][0] < W.DEFS.ak47.recoil[0][0], 'AK kicks harder than M4');
ok(W.DEFS.deagle.recoil[0][0] > 0.05 && W.DEFS.nova.recoil[0][0] > 0.04, 'deagle/nova big first kick');
ok(typeof W.drawViewmodel === 'function' && typeof W.tryFire === 'function' && typeof W.update === 'function' &&
  typeof W.hudInfo === 'function' && typeof W.spreadOf === 'function' && typeof W.resetPlayerLoadout === 'function' &&
  typeof W.switchTo === 'function' && typeof W.tryReload === 'function' && typeof W.give === 'function' &&
  typeof W.viewFov === 'function' && typeof W.killRewardOf === 'function', 'all CONTRACT §6 entry points exist');

/* ==================================================================
   2. AK-47 spray: pitch climbs every shot, ammo decrements
   ================================================================== */
console.log('\n--- 2. AK-47 recoil climb ---');
resetGame();
let akw = equip(player, 'ak47');
player.intent.wantFire = true;
const pitch0 = player.pitch;
let shots = 0, prevPitch = player.pitch, pitchMonotonic = true, spreadGrowth = [];
for (let i = 0; i < 30; i++) {
  fakeGame.time += 1 / 60;
  akw.cooldown = 0;
  akw.drawTimer = 0;
  const fired = W.tryFire(player) === true;
  if (fired) {
    shots++;
    if (!(player.pitch > prevPitch)) pitchMonotonic = false;
    prevPitch = player.pitch;
    spreadGrowth.push(akw.spread);
  }
}
ok(shots >= 10, 'AK fired >=10 shots while held', 'shots=' + shots);
ok(pitchMonotonic, 'AK actor.pitch increased on EVERY shot (spray climb)');
ok(akw.ammo === W.DEFS.ak47.mag - shots, 'AK ammo decremented per shot', akw.ammo + '/' + shots);
ok(akw.recoilPitch > 0.1, 'AK accumulated recoilPitch > 0.1 rad', akw.recoilPitch.toFixed(3));
ok(spreadGrowth.length > 3 && spreadGrowth[spreadGrowth.length - 1] > spreadGrowth[0], 'spread/bloom grows while spraying',
  spreadGrowth[0].toFixed(4) + ' -> ' + spreadGrowth[spreadGrowth.length - 1].toFixed(4));
ok(ok_spreadMax(spreadGrowth) <= W.DEFS.ak47.bloomMax + 1e-6, 'bloom clamped to bloomMax');
function ok_spreadMax(arr) { let m = 0; for (let i = 0; i < arr.length; i++) if (arr[i] > m) m = arr[i]; return m; }
ok(shakeMax > 0.1 && firedCount === shots, 'screen shake + onWeaponFired on every shot', 'shake=' + shakeMax + ' fired=' + firedCount);
const yawDrifted = Math.abs(akw.recoilYaw) > 0.001;
ok(yawDrifted, 'AK pattern sways yaw (left-right S)', akw.recoilYaw.toFixed(3));

/* ==================================================================
   3. recoil recovery + bloom decay
   ================================================================== */
console.log('\n--- 3. recoil recovery ---');
player.intent.wantFire = false;
step(90); // 1.5s
ok(Math.abs(akw.recoilPitch) < 0.004, 'recoilPitch decays to ~0 after 1.5s idle', akw.recoilPitch.toFixed(5));
ok(Math.abs(akw.recoilYaw) < 0.004, 'recoilYaw decays to ~0 after 1.5s idle', akw.recoilYaw.toFixed(5));
ok(Math.abs(player.pitch - pitch0) < 0.02, 'aim returned to pre-spray pitch', player.pitch.toFixed(4) + ' vs ' + pitch0.toFixed(4));
ok(akw.spread < 0.006, 'bloom decayed after idle', akw.spread.toFixed(4));

/* ==================================================================
   4. reload
   ================================================================== */
console.log('\n--- 4. reload ---');
akw.shotIndex = 0;
akw.ammo = 1; akw.reserve = 90; akw.cooldown = 0; akw.drawTimer = 0;
ok(W.tryReload(player) === true, 'tryReload starts');
ok(akw.reloading > 0, 'reloading timer set', akw.reloading.toFixed(2));
maybeReloadDoesNotFire(akw);
step(Math.ceil((W.DEFS.ak47.reloadTime + 0.2) * 60));
ok(akw.reloading === 0, 'reload finished');
ok(akw.ammo === W.DEFS.ak47.mag, 'mag refilled to full', akw.ammo);
ok(akw.reserve === 61, 'reserve reduced by taken ammo', akw.reserve);
function maybeReloadDoesNotFire(w) {
  const wfBefore = w.ammo;
  player.intent.wantFire = true;
  W.tryFire(player);
  player.intent.wantFire = false;
  ok(w.ammo === wfBefore, 'cannot fire during reload');
}

/* ==================================================================
   5. semi-auto edge detection
   ================================================================== */
console.log('\n--- 5. semi-auto edge ---');
resetGame();
const gw = equip(player, 'glock');
player.intent.wantFire = true;
for (let i = 0; i < 30; i++) { fakeGame.time += 1 / 60; W.tryFire(player); W.update(1 / 60); }
ok(gw.ammo === W.DEFS.glock.mag - 1, 'holding semi-auto fires exactly once', 'ammo=' + gw.ammo);
player.intent.wantFire = false;
for (let i = 0; i < 3; i++) W.update(1 / 60);
player.intent.wantFire = true;
fakeGame.time += 1 / 60;
const fired2 = W.tryFire(player) === true;
ok(fired2 && gw.ammo === W.DEFS.glock.mag - 2, 'releasing + re-pressing semi-auto fires again');

/* ==================================================================
   6. shotgun pellets
   ================================================================== */
console.log('\n--- 6. shotgun pellets ---');
resetGame();
const nw = equip(player, 'nova');
raycastMode = 'world';
raycastLog = [];
player.intent.wantFire = true;
fakeGame.time += 1 / 60;
W.tryFire(player);
ok(raycastLog.length === 8, 'Nova fires 8 hitscan pellets', 'rays=' + raycastLog.length);
ok(nw.ammo === 7, 'Nova consumes one shell', 'ammo=' + nw.ammo);

/* ==================================================================
   7. damage falloff / headshot multiplier (AK)
   ================================================================== */
console.log('\n--- 7. damage falloff + headshots ---');
resetGame();
const akw2 = equip(player, 'ak47');
player.yaw = 0; player.pitch = 0;
const tgt = actors[2];
raycastMode = 'actor'; raycastHit = tgt;
raycastDist = 10; raycastHead = false;
damageLog = [];
player.intent.wantFire = true;
fakeGame.time += 1 / 60;
W.tryFire(player);
ok(damageLog.length === 1, 'AK hit called CS.Game.damage once');
near(damageLog[0].amount, 36, 0.01, 'AK close-range body damage 36');
ok(damageLog[0].opts.attacker === player && damageLog[0].opts.weaponName === 'AK-47', 'damage opts carry attacker + weapon name');
ok(typeof damageLog[0].opts.dir === 'object' && damageLog[0].opts.dir.x !== undefined, 'damage opts carry dir');

akw2.cooldown = 0;
raycastDist = 120; raycastHead = false; damageLog = [];
fakeGame.time += 1 / 60;
W.tryFire(player);
near(damageLog[0].amount, 36 * 0.70, 0.5, 'AK falloff at long range');

akw2.cooldown = 0;
raycastDist = 10; raycastHead = true; damageLog = [];
fakeGame.time += 1 / 60;
W.tryFire(player);
near(damageLog[0].amount, 36 * 4, 0.01, 'AK headshot x4');

/* ==================================================================
   8. bots get recoil + spread + aimError
   ================================================================== */
console.log('\n--- 8. bots are not free ---');
resetGame();
const bot = actors[1];
{
  const bw = equip(bot, 'ak47');
  bot.intent.wantFire = true;
  let bshots = 0, mono = true, prev = bot.pitch;
  for (let i = 0; i < 40; i++) {
    fakeGame.time += 1 / 60;
    bw.cooldown = 0; bw.drawTimer = 0;
    if (W.tryFire(bot) === true) { bshots++; if (!(bot.pitch > prev)) mono = false; prev = bot.pitch; }
  }
  ok(bshots >= 8 && mono, 'bot spray also climbs via recoil', 'shots=' + bshots);
}

resetGame();
const bot2 = actors[1];
const bw2 = equip(bot2, 'ak47');
bot2.ai.aimError = 0.5;
raycastMode = 'none';
bot2.intent.wantFire = false;
let maxAng = 0, rays = 0;
for (let t = 0; t < 5; t++) {
  bot2.yaw = 0; bot2.pitch = 0;
  bot2._fireHeld = false;
  bot2.intent.wantFire = true;
  bw2.cooldown = 0; bw2.drawTimer = 0;
  fakeGame.time += 1 / 60;
  raycastLog = [];
  if (W.tryFire(bot2) === true) {
    rays++;
    const baseDir = CS.dirFromAngles(0, 0);
    for (let k = 0; k < raycastLog.length; k++) {
      const rd = raycastLog[k].dir;
      const dot = Math.min(1, Math.max(-1, rd.x * baseDir.x + rd.y * baseDir.y + rd.z * baseDir.z));
      const ang = Math.acos(dot);
      if (ang > maxAng) maxAng = ang;
    }
  }
}
ok(rays === 5, 'bot fired all 5 rays', 'rays=' + rays);
ok(maxAng > 0.05 && maxAng < 0.65, 'bot aimError offset applied to shot direction', 'ang=' + maxAng.toFixed(3));

/* movement spread */
resetGame();
const mv = equip(player, 'ak47');
const sStill = W.spreadRadians(player);
player.vel.x = 5; player.onGround = true;
const sRun = W.spreadRadians(player);
ok(sRun > sStill * 1.5, 'moving doubles+ the spread', sStill.toFixed(4) + ' -> ' + sRun.toFixed(4));
player.crouching = true; player.vel.x = 0;
const sCrouch = W.spreadRadians(player);
player.crouching = false;
ok(sCrouch < sStill + 1e-6, 'crouching keeps/tightens spread', sCrouch.toFixed(4));

/* ==================================================================
   9. AWP zoom: game.js writes w.zoom directly, weapons must respect it
   ================================================================== */
console.log('\n--- 9. AWP zoom ---');
resetGame();
const aw = equip(player, 'awp');
near(W.viewFov(player), 90, 0.01, 'unscoped fov 90');
const spreadHip = W.spreadOf(player);
aw.zoom = 1; // simulate game.js onAltPressed
W.update(1 / 60);
ok(aw.zoom > 0.9, 'external zoom write honoured (not clobbered by update)', aw.zoom.toFixed(2));
ok(W.isScoped(player) === true, 'isScoped true');
near(W.viewFov(player), 40, 2, 'scoped viewFov ~40');
ok(W.spreadOf(player) < spreadHip * 0.5, 'scoped spread much smaller', W.spreadOf(player).toFixed(3) + ' vs ' + spreadHip.toFixed(3));
step(60);
ok(aw.zoom > 0.95, 'stays scoped while held');
aw.zoom = 0; // simulate second right-click
step(70);
ok(aw.zoom < 0.05, 'unscopes after external write of 0', aw.zoom.toFixed(3));
near(W.viewFov(player), 90, 0.5, 'fov back to 90');

/* ==================================================================
   10. loadout / switching / hudInfo / knife
   ================================================================== */
console.log('\n--- 10. loadout / hud / knife ---');
resetGame();
W.resetPlayerLoadout(player, 'T');
ok(player.slots.secondary === 'glock' && player.weapon.id === 'glock', 'T loadout = glock');
W.resetPlayerLoadout(player, 'CT');
ok(player.slots.secondary === 'usp' && player.weapon.id === 'usp', 'CT loadout = usp');
W.give(player, 'p250', { fullAmmo: true });
ok(player.slots.secondary === 'p250', 'give(p250) fills secondary slot');
const sw = W.switchTo(player, 'secondary');
ok(sw && sw.id === 'p250', 'switchTo(secondary) returns p250');
ok(W.switchTo(player, 'primary') === null, 'switchTo(primary) with empty slot returns null');
W.switchTo(player, 'knife');
ok(player.weapon.id === 'knife', 'switchTo(knife)');
ok(player.weapon.ammo === 0 && player.weapon.reserve === 0, 'knife has no ammo');
const hi = W.hudInfo(player);
ok(hi.name === 'Knife' && hi.melee === true && hi.ammo === 0, 'hudInfo knife');
W.give(player, 'ak47', { fullAmmo: true });
const hi2 = W.hudInfo(player);
ok(hi2.name === 'AK-47' && hi2.ammo === 30 && hi2.reserve === 90 && hi2.reloading === false, 'hudInfo ak47 ammo/reserve');
ok(hi2.progress === 0, 'hudInfo reload progress 0 when not reloading');
player.weapon.drawTimer = 0;
player.weapon.ammo = 10; W.tryReload(player);
step(30); // let reload progress a bit
const hi3 = W.hudInfo(player);
ok(hi3.reloading === true && hi3.progress > 0 && hi3.progress < 1, 'hudInfo reload progress between 0..1', hi3.progress.toFixed(2));
ok(W.spreadOf(player) >= 0 && W.spreadOf(player) <= 1, 'spreadOf normalised 0..1', W.spreadOf(player).toFixed(3));

/* ammo state must survive weapon switches (per-slot instance cache) */
resetGame();
W.resetPlayerLoadout(player, 'CT');
W.give(player, 'ak47', { fullAmmo: true });
player.weapon.ammo = 17;
const akInst = player.weapon;
W.switchTo(player, 'secondary');
ok(player.weapon.id === 'usp', 'switch to pistol');
W.switchTo(player, 'primary');
ok(player.weapon === akInst && player.weapon.ammo === 17, 'ammo state persists across slot switches', player.weapon.ammo);
W.switchTo(player, 'knife');
W.switchTo(player, 'next');
ok(player.weapon && player.weapon.id === 'ak47', 'next-slot cycling works', player.weapon && player.weapon.id);

/* knife melee: front vs back damage */
resetGame();
const kw = equip(player, 'knife');
const victim = actors[2];
raycastMode = 'actor'; raycastHit = victim; raycastDist = 1.4; raycastHead = false;
player.pos = { x: 0, y: 0, z: 0 }; player.yaw = 0;
victim.pos = { x: 0, y: 0, z: 1.4 }; victim.yaw = Math.PI; // facing the attacker => front stab
damageLog = []; fakeGame.time += 1 / 60;
player.intent.wantFire = true;
ok(W.tryFire(player) === true, 'knife swing fires');
ok(damageLog.length === 1 && Math.abs(damageLog[0].amount - 55) < 0.01, 'knife front stab = 55', damageLog[0] && damageLog[0].amount);
kw.cooldown = 0;
victim.yaw = 0; // facing same way as attacker => back exposed
damageLog = []; fakeGame.time += 1 / 60;
player.intent.wantFire = false; W.tryFire(player);
player.intent.wantFire = true;
W.tryFire(player);
ok(damageLog.length === 1 && Math.abs(damageLog[0].amount - 180) < 0.01, 'knife backstab = 180', damageLog[0] && damageLog[0].amount);
ok(kw.ammo === 0, 'knife never consumes ammo');

/* ==================================================================
   11. graceful degradation without CS.Game
   ================================================================== */
console.log('\n--- 11. missing CS.Game safety ---');
const savedGame = CS.Game;
let threw = false;
try {
  CS.Game = undefined;
  W.update(1 / 60);
  W.tryFire(player);
  W.hudInfo(player);
  W.spreadOf(player);
  W.viewFov(player);
  W.tryReload(player);
  W.drawViewmodel();
} catch (e) { threw = true; console.error(e); }
CS.Game = savedGame;
ok(!threw, 'all entry points survive a missing CS.Game');

/* ==================================================================
   summary
   ================================================================== */
console.log('\n========================================');
console.log('PASS: ' + pass + '   FAIL: ' + fail);
if (fail) { console.log('failures:'); for (const f of failures) console.log('  - ' + f); }
console.log(fail === 0 ? 'SELF-TEST OK' : 'SELF-TEST FAILED');
process.exit(fail === 0 ? 0 : 1);
