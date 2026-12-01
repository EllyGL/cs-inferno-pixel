/* =========================================================================
   weapons.js — WEAPONS module.  CONTRACT.md §6.
   Gun data, per-weapon recoil patterns, spread/bloom, hitscan firing,
   reloads, switching, hitscan effects (tracer/impact/blood/muzzle flash)
   and a chunky pixel first-person viewmodel.
   Zero dependencies, classic script, no modules, no assets.
   ========================================================================= */
(function (CS) {
'use strict';
if (!CS) return;

var DEG = Math.PI / 180;

/* core.js lazily creates the beam list in beginFrame(); make sure tracers can
   never throw if a shot is resolved before the first rendered frame. */
if (CS.Engine && !CS.Engine._beamList) CS.Engine._beamList = [];

/* =========================== small helpers =========================== */
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function clampPitch(p) { return p > 1.52 ? 1.52 : (p < -1.52 ? -1.52 : p); }
function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }

function dirFromYP(yaw, pitch, out) {
  var cp = Math.cos(pitch);
  out.x = Math.sin(yaw) * cp;
  out.y = Math.sin(pitch);
  out.z = Math.cos(yaw) * cp;
  return out;
}
function eyeOf(a, out) {
  out.x = a.pos.x;
  out.y = a.pos.y + num(a.eyeHeight, 1.62);
  out.z = a.pos.z;
  return out;
}

/* =========================== colours =========================== */
/* deliberately mid-tone: the viewmodel shader lights faces from one direction,
   dark albedo turns into unreadable black slabs on the bottom of the screen. */
var CC = {
  metal: 0x5d6875, dark: 0x404852, steel: 0x8a95a3,
  poly: 0x333a44, poly2: 0x454e5a,
  wood: 0x8a5a30, wood2: 0x6a4522,
  olive: 0x5a6642, olive2: 0x44502f,
  glove: 0x8a674a, glove2: 0x664a30,
  sleeveT: 0x6a5236, sleeveCT: 0x404c5c,
  blade: 0xc8d2dc, blade2: 0xe8eef4,
  ivory: 0xfff6d0, hot: 0xffcf6a, blue: 0x9fe0ff, brass: 0xc8a03c
};

/* =========================== DEFS =========================== */
function mkDef(o) {
  var d = {
    id: o.id, name: o.name, slot: o.slot, price: o.price,
    buyCategory: o.buyCategory || 'rifle', team: o.team || null,
    damage: o.damage, rpm: o.rpm, auto: !!o.auto,
    mag: o.mag || 0, reserve: o.reserve || 0,
    reloadTime: o.reloadTime || 0, drawTime: o.drawTime || 0.5,
    spread: o.spread || 0, spreadMoving: o.spreadMoving || 0, spreadJump: o.spreadJump || 0,
    spreadCrouchMult: o.spreadCrouchMult || 0.8,
    recoil: o.recoil || [[0.01, 0]],
    bloom: o.bloom || 0, bloomMax: o.bloomMax || 0, bloomDecay: o.bloomDecay || 0.08,
    recovery: o.recovery || 6.5,
    kick: o.kick || 0.35, kickRecover: o.kickRecover || 7,
    shake: o.shake || 0.1,
    armorPen: o.armorPen || 0.5,
    range: o.range || 60,
    rangeFalloff: o.rangeFalloff || { start: 20, end: 60, minMult: 0.6 },
    pellets: o.pellets || 1,
    hsMult: o.hsMult || 3.5,
    moveSpeedMult: o.moveSpeedMult || 1,
    killReward: o.killReward || 300,
    zoom: o.zoom || 0,
    scopedSpreadMult: o.scopedSpreadMult || 0.08,
    recoilCrouchMult: o.recoilCrouchMult || 0.7,
    sound: o.sound || 'shot_rifle',
    silenced: !!o.silenced,
    tracerColor: o.tracerColor || 0xffe08a,
    boltReload: !!o.boltReload,
    swingArc: o.swingArc || 0,
    swingTime: o.swingTime || 0,
    backstabDamage: o.backstabDamage || 0,
    pumpTime: o.pumpTime || 0,
    holdRepull: o.holdRepull || 0.30
  };
  return d;
}

var DEFS = {
  /* ---------------- melee ---------------- */
  knife: mkDef({
    id: 'knife', name: 'Knife', slot: 'knife', price: 0, buyCategory: 'knife', team: null,
    damage: 55, backstabDamage: 180, rpm: 150, auto: false,
    mag: 0, reserve: 0, reloadTime: 0, drawTime: 0.32,
    spread: 0, spreadMoving: 0, spreadJump: 0, spreadCrouchMult: 1,
    recoil: [[0.0016, 0.0010]],
    bloom: 0, bloomMax: 0, bloomDecay: 0,
    recovery: 10, kick: 0.16, shake: 0.05,
    armorPen: 0.85, range: 2.4,
    rangeFalloff: { start: 1.4, end: 2.6, minMult: 0.72 },
    pellets: 1, hsMult: 3.5, moveSpeedMult: 1.08, killReward: 900,
    sound: 'knife_swing', tracerColor: 0xffffff,
    swingArc: 0.50, swingTime: 0.28
  }),

  /* ---------------- pistols ---------------- */
  glock: mkDef({
    id: 'glock', name: 'Glock-18', slot: 'secondary', price: 200, buyCategory: 'pistol', team: 'T',
    damage: 30, rpm: 400, auto: false,
    mag: 20, reserve: 120, reloadTime: 2.2, drawTime: 0.5,
    spread: 0.0085, spreadMoving: 0.060, spreadJump: 0.13, spreadCrouchMult: 0.78,
    recoil: [
      [0.012, 0.003], [0.014, -0.002], [0.013, 0.004], [0.012, -0.003], [0.011, 0.005],
      [0.010, -0.005], [0.009, 0.006], [0.008, -0.006], [0.007, 0.005], [0.006, -0.005],
      [0.006, 0.004], [0.005, -0.004], [0.005, 0.005], [0.004, -0.005], [0.004, 0.004],
      [0.004, -0.004], [0.003, 0.003], [0.003, -0.003], [0.003, 0.002], [0.002, -0.002]
    ],
    bloom: 0.006, bloomMax: 0.038, bloomDecay: 0.12,
    recovery: 8.2, kick: 0.45, shake: 0.10,
    armorPen: 0.47, range: 55,
    rangeFalloff: { start: 18, end: 52, minMult: 0.50 },
    pellets: 1, hsMult: 4, moveSpeedMult: 1.0, killReward: 300,
    sound: 'shot_pistol', tracerColor: 0xffe6a8
  }),
  usp: mkDef({
    id: 'usp', name: 'USP-S', slot: 'secondary', price: 200, buyCategory: 'pistol', team: 'CT',
    damage: 35, rpm: 352, auto: false,
    mag: 12, reserve: 24, reloadTime: 2.2, drawTime: 0.5,
    spread: 0.0060, spreadMoving: 0.050, spreadJump: 0.12, spreadCrouchMult: 0.78,
    recoil: [
      [0.010, 0.002], [0.011, -0.002], [0.010, 0.003], [0.009, -0.003], [0.008, 0.003],
      [0.007, -0.003], [0.006, 0.003], [0.006, -0.002], [0.005, 0.002], [0.005, -0.002],
      [0.004, 0.002], [0.004, -0.001]
    ],
    bloom: 0.005, bloomMax: 0.030, bloomDecay: 0.13,
    recovery: 8.6, kick: 0.35, shake: 0.07,
    armorPen: 0.505, range: 60,
    rangeFalloff: { start: 20, end: 55, minMult: 0.55 },
    pellets: 1, hsMult: 4, moveSpeedMult: 1.0, killReward: 300,
    sound: 'shot_silenced', silenced: true, tracerColor: 0xdfe8ff
  }),
  p250: mkDef({
    id: 'p250', name: 'P250', slot: 'secondary', price: 300, buyCategory: 'pistol', team: null,
    damage: 38, rpm: 400, auto: false,
    mag: 13, reserve: 26, reloadTime: 2.2, drawTime: 0.52,
    spread: 0.0080, spreadMoving: 0.060, spreadJump: 0.135, spreadCrouchMult: 0.78,
    recoil: [
      [0.017, 0.003], [0.018, -0.003], [0.016, 0.004], [0.014, -0.004], [0.012, 0.005],
      [0.011, -0.005], [0.010, 0.005], [0.009, -0.004], [0.008, 0.004], [0.007, -0.004],
      [0.006, 0.003], [0.006, -0.003], [0.005, 0.003], [0.005, -0.002], [0.004, 0.002]
    ],
    bloom: 0.007, bloomMax: 0.042, bloomDecay: 0.11,
    recovery: 7.6, kick: 0.48, shake: 0.11,
    armorPen: 0.64, range: 65,
    rangeFalloff: { start: 20, end: 58, minMult: 0.52 },
    pellets: 1, hsMult: 4, moveSpeedMult: 1.0, killReward: 300,
    sound: 'shot_pistol', tracerColor: 0xffe6a8
  }),
  deagle: mkDef({
    id: 'deagle', name: 'Desert Eagle', slot: 'secondary', price: 700, buyCategory: 'pistol', team: null,
    damage: 63, rpm: 267, auto: false,
    mag: 7, reserve: 35, reloadTime: 2.2, drawTime: 0.8,
    spread: 0.0065, spreadMoving: 0.075, spreadJump: 0.16, spreadCrouchMult: 0.85,
    recoil: [
      [0.085, 0.004], [0.060, -0.010], [0.048, 0.008], [0.040, -0.006],
      [0.034, 0.006], [0.030, -0.004], [0.026, 0.004]
    ],
    bloom: 0.022, bloomMax: 0.075, bloomDecay: 0.10,
    recovery: 4.2, kick: 1.15, kickRecover: 5.5, shake: 0.38,
    armorPen: 0.93, range: 75,
    rangeFalloff: { start: 24, end: 65, minMult: 0.60 },
    pellets: 1, hsMult: 4, moveSpeedMult: 0.98, killReward: 300,
    sound: 'shot_pistol', tracerColor: 0xffeaa0
  }),

  /* ---------------- SMGs ---------------- */
  mp9: mkDef({
    id: 'mp9', name: 'MP9', slot: 'primary', price: 1250, buyCategory: 'smg', team: 'CT',
    damage: 26, rpm: 857, auto: true,
    mag: 30, reserve: 120, reloadTime: 2.1, drawTime: 0.55,
    spread: 0.0100, spreadMoving: 0.050, spreadJump: 0.14, spreadCrouchMult: 0.75,
    recoil: [
      [0.010, 0.001], [0.010, -0.002], [0.009, 0.003], [0.009, -0.003], [0.008, 0.004],
      [0.008, -0.004], [0.007, 0.005], [0.007, -0.005], [0.006, 0.005], [0.006, -0.005],
      [0.005, 0.004], [0.005, -0.004], [0.005, 0.005], [0.004, -0.005], [0.004, 0.004],
      [0.004, -0.004], [0.004, 0.003], [0.003, -0.003], [0.003, 0.003], [0.003, -0.003],
      [0.003, 0.002], [0.003, -0.002], [0.002, 0.002], [0.002, -0.002]
    ],
    bloom: 0.0065, bloomMax: 0.052, bloomDecay: 0.11,
    recovery: 7.4, kick: 0.34, kickRecover: 8, shake: 0.08,
    armorPen: 0.605, range: 80,
    rangeFalloff: { start: 14, end: 48, minMult: 0.55 },
    pellets: 1, hsMult: 3.5, moveSpeedMult: 1.02, killReward: 600,
    sound: 'shot_smg', tracerColor: 0xffe08a
  }),
  mac10: mkDef({
    id: 'mac10', name: 'MAC-10', slot: 'primary', price: 1050, buyCategory: 'smg', team: 'T',
    damage: 29, rpm: 800, auto: true,
    mag: 30, reserve: 100, reloadTime: 2.6, drawTime: 0.55,
    spread: 0.0115, spreadMoving: 0.058, spreadJump: 0.15, spreadCrouchMult: 0.75,
    recoil: [
      [0.012, 0.002], [0.012, -0.003], [0.011, 0.004], [0.010, -0.005], [0.010, 0.006],
      [0.009, -0.006], [0.008, 0.007], [0.008, -0.007], [0.007, 0.006], [0.007, -0.006],
      [0.006, 0.006], [0.006, -0.006], [0.005, 0.005], [0.005, -0.005], [0.005, 0.006],
      [0.004, -0.006], [0.004, 0.005], [0.004, -0.005], [0.004, 0.004], [0.003, -0.004],
      [0.003, 0.004], [0.003, -0.004], [0.003, 0.003], [0.002, -0.003]
    ],
    bloom: 0.008, bloomMax: 0.060, bloomDecay: 0.10,
    recovery: 6.8, kick: 0.40, kickRecover: 8, shake: 0.10,
    armorPen: 0.575, range: 75,
    rangeFalloff: { start: 12, end: 44, minMult: 0.52 },
    pellets: 1, hsMult: 3.5, moveSpeedMult: 1.02, killReward: 600,
    sound: 'shot_smg', tracerColor: 0xffd97a
  }),

  /* ---------------- shotguns ---------------- */
  nova: mkDef({
    id: 'nova', name: 'Nova', slot: 'primary', price: 1050, buyCategory: 'shotgun', team: null,
    damage: 24, rpm: 68, auto: false,
    mag: 8, reserve: 32, reloadTime: 3.3, drawTime: 0.9,
    spread: 0.042, spreadMoving: 0.040, spreadJump: 0.10, spreadCrouchMult: 0.85,
    recoil: [
      [0.070, 0.006], [0.060, -0.008], [0.052, 0.010], [0.046, -0.010], [0.040, 0.008],
      [0.036, -0.008], [0.032, 0.006], [0.028, -0.006], [0.024, 0.005], [0.020, -0.005]
    ],
    bloom: 0.010, bloomMax: 0.045, bloomDecay: 0.08,
    recovery: 4.6, kick: 1.0, kickRecover: 5.5, shake: 0.30,
    armorPen: 0.50, range: 32,
    rangeFalloff: { start: 4, end: 24, minMult: 0.20 },
    pellets: 8, hsMult: 3.5, moveSpeedMult: 0.92, killReward: 900,
    sound: 'shot_shotgun', tracerColor: 0xffc060,
    boltReload: true, pumpTime: 0.34
  }),

  /* ---------------- rifles ---------------- */
  ak47: mkDef({
    id: 'ak47', name: 'AK-47', slot: 'primary', price: 2700, buyCategory: 'rifle', team: 'T',
    damage: 36, rpm: 600, auto: true,
    mag: 30, reserve: 90, reloadTime: 2.5, drawTime: 0.85,
    spread: 0.0055, spreadMoving: 0.082, spreadJump: 0.19, spreadCrouchMult: 0.66,
    recoil: [
      [0.022, 0.000], [0.021, 0.001], [0.019, -0.001], [0.016, 0.002], [0.013, -0.002],
      [0.011, 0.003], [0.009, -0.003], [0.007, 0.004], [0.004, -0.005], [0.003, 0.006],
      [0.003, 0.007], [0.002, 0.005], [0.002, 0.001], [0.002, -0.004], [0.002, -0.007],
      [0.002, -0.006], [0.002, -0.002], [0.002, 0.004], [0.002, 0.007], [0.002, 0.006],
      [0.002, 0.002], [0.002, -0.004], [0.002, -0.007], [0.002, -0.005], [0.002, 0.000],
      [0.002, 0.004], [0.002, 0.006], [0.002, 0.003], [0.002, -0.002], [0.002, -0.005]
    ],
    bloom: 0.0062, bloomMax: 0.055, bloomDecay: 0.075,
    recovery: 6.5, kick: 0.60, kickRecover: 7, shake: 0.16,
    armorPen: 0.775, range: 120,
    rangeFalloff: { start: 32, end: 110, minMult: 0.70 },
    pellets: 1, hsMult: 4, moveSpeedMult: 0.93, killReward: 300,
    sound: 'shot_rifle', tracerColor: 0xffe08a
  }),
  m4a4: mkDef({
    id: 'm4a4', name: 'M4A4', slot: 'primary', price: 3100, buyCategory: 'rifle', team: 'CT',
    damage: 33, rpm: 666, auto: true,
    mag: 30, reserve: 90, reloadTime: 3.1, drawTime: 0.85,
    spread: 0.0048, spreadMoving: 0.072, spreadJump: 0.17, spreadCrouchMult: 0.64,
    recoil: [
      [0.014, 0.001], [0.013, -0.001], [0.012, 0.002], [0.010, -0.002], [0.009, 0.003],
      [0.008, -0.003], [0.007, 0.004], [0.006, -0.004], [0.005, 0.005], [0.004, -0.005],
      [0.003, 0.006], [0.003, 0.006], [0.002, 0.005], [0.002, 0.003], [0.002, 0.000],
      [0.002, -0.003], [0.002, -0.006], [0.002, -0.006], [0.002, -0.004], [0.002, -0.001],
      [0.002, 0.002], [0.002, 0.005], [0.002, 0.006], [0.002, 0.005], [0.002, 0.002],
      [0.002, -0.002], [0.002, -0.005], [0.002, -0.006], [0.002, -0.004], [0.002, -0.001]
    ],
    bloom: 0.0055, bloomMax: 0.050, bloomDecay: 0.08,
    recovery: 7.6, kick: 0.50, kickRecover: 7.5, shake: 0.13,
    armorPen: 0.70, range: 120,
    rangeFalloff: { start: 30, end: 110, minMult: 0.72 },
    pellets: 1, hsMult: 4, moveSpeedMult: 0.95, killReward: 300,
    sound: 'shot_rifle', tracerColor: 0xfff2c0
  }),

  /* ---------------- sniper ---------------- */
  awp: mkDef({
    id: 'awp', name: 'AWP', slot: 'primary', price: 4750, buyCategory: 'sniper', team: null,
    damage: 115, rpm: 41, auto: false,
    mag: 10, reserve: 30, reloadTime: 3.7, drawTime: 1.1,
    spread: 0.020, spreadMoving: 0.11, spreadJump: 0.24, spreadCrouchMult: 0.92,
    recoil: [
      [0.150, 0.010], [0.130, -0.012], [0.110, 0.014],
      [0.095, -0.012], [0.085, 0.010], [0.075, -0.010]
    ],
    bloom: 0.030, bloomMax: 0.080, bloomDecay: 0.09,
    recovery: 3.5, kick: 1.30, kickRecover: 5, shake: 0.45,
    armorPen: 0.97, range: 160,
    rangeFalloff: { start: 80, end: 160, minMult: 0.85 },
    pellets: 1, hsMult: 4, moveSpeedMult: 0.84, killReward: 600,
    zoom: 40, scopedSpreadMult: 0.06,
    sound: 'shot_sniper', tracerColor: 0xcfe4ff, boltReload: true
  })
};

/* =========================== viewmodels =========================== */
function B(x, y, z, w, h, d, c, rx, ry, em, mag, pump) {
  return { x: x, y: y, z: z, w: w, h: h, d: d, c: c, rx: rx || 0, ry: ry || 0, em: !!em, mag: !!mag, pump: !!pump };
}

var MODELS = {
  knife: {
    anchor: [0.150, -0.115, -0.30], kickScale: 0.45, kickBack: 0.6,
    muzzle: null, right: [0, -0.020, 0.035], left: null,
    boxes: [
      B(0, 0.035, -0.20, 0.018, 0.022, 0.30, CC.blade),
      B(0, 0.035, -0.37, 0.012, 0.018, 0.07, CC.blade2),
      B(0, 0.020, -0.03, 0.034, 0.024, 0.03, CC.dark),
      B(0, 0.000, 0.06, 0.028, 0.032, 0.14, 0x2a2622),
      B(0, 0.000, 0.14, 0.034, 0.036, 0.02, CC.steel)
    ]
  },
  glock: {
    anchor: [0.140, -0.120, -0.26], kickScale: 0.9, kickBack: 1.0,
    muzzle: [0, 0.030, -0.35], right: [0.0, -0.082, -0.005], left: [0.020, -0.078, -0.075],
    boxes: [
      B(0, 0.030, -0.17, 0.046, 0.056, 0.28, CC.poly2),
      B(0, 0.060, -0.17, 0.034, 0.010, 0.24, CC.steel),
      B(0, -0.008, -0.13, 0.040, 0.042, 0.22, CC.poly),
      B(0, -0.090, -0.005, 0.042, 0.13, 0.058, CC.poly, -0.32),
      B(0, 0.030, -0.33, 0.024, 0.024, 0.03, CC.steel),
      B(0, 0.060, -0.28, 0.012, 0.016, 0.012, CC.dark),
      B(0, 0.060, -0.05, 0.020, 0.016, 0.014, CC.dark)
    ]
  },
  usp: {
    anchor: [0.140, -0.120, -0.26], kickScale: 0.75, kickBack: 0.9,
    muzzle: [0, 0.032, -0.52], right: [0.0, -0.082, -0.005], left: [0.020, -0.078, -0.075],
    boxes: [
      B(0, 0.030, -0.17, 0.046, 0.056, 0.26, CC.poly2),
      B(0, 0.060, -0.13, 0.034, 0.010, 0.22, CC.steel),
      B(0, -0.008, -0.13, 0.040, 0.042, 0.22, CC.poly),
      B(0, -0.090, 0.0, 0.042, 0.13, 0.058, CC.poly, -0.32),
      B(0, 0.032, -0.40, 0.036, 0.036, 0.22, CC.dark),
      B(0, 0.060, -0.38, 0.020, 0.014, 0.012, CC.dark)
    ]
  },
  p250: {
    anchor: [0.140, -0.120, -0.26], kickScale: 0.95, kickBack: 1.0,
    muzzle: [0, 0.030, -0.38], right: [0.0, -0.082, -0.005], left: [0.020, -0.078, -0.075],
    boxes: [
      B(0, 0.030, -0.18, 0.046, 0.058, 0.28, CC.poly2),
      B(0, 0.062, -0.18, 0.036, 0.010, 0.24, CC.steel),
      B(0, 0.034, -0.30, 0.042, 0.050, 0.08, CC.steel),
      B(0, -0.006, -0.13, 0.040, 0.044, 0.22, CC.dark),
      B(0, -0.092, 0.0, 0.042, 0.13, 0.058, CC.poly, -0.32),
      B(0, 0.060, -0.28, 0.012, 0.016, 0.012, CC.dark)
    ]
  },
  deagle: {
    anchor: [0.140, -0.120, -0.26], kickScale: 1.6, kickBack: 1.9,
    muzzle: [0, 0.040, -0.42], right: [0.0, -0.086, -0.005], left: [0.020, -0.080, -0.075],
    boxes: [
      B(0, 0.032, -0.20, 0.052, 0.070, 0.34, CC.steel),
      B(0, 0.074, -0.20, 0.020, 0.016, 0.20, CC.dark),
      B(0, -0.006, -0.12, 0.044, 0.050, 0.24, CC.dark),
      B(0, -0.096, 0.0, 0.046, 0.14, 0.060, CC.poly, -0.30),
      B(0, 0.040, -0.38, 0.030, 0.030, 0.03, CC.steel),
      B(0, 0.075, -0.30, 0.014, 0.016, 0.014, CC.dark)
    ]
  },
  mp9: {
    anchor: [0.155, -0.120, -0.26], kickScale: 0.7, kickBack: 0.8,
    muzzle: [0, 0.038, -0.47], right: [0.0, -0.058, -0.005], left: [0.0, -0.030, -0.40],
    boxes: [
      B(0, 0.012, -0.16, 0.050, 0.070, 0.28, CC.poly2),
      B(0, 0.038, -0.36, 0.022, 0.022, 0.18, CC.metal),
      B(0, -0.075, -0.10, 0.042, 0.16, 0.065, CC.dark, 0.16, 0, false, true),
      B(0, 0.055, -0.24, 0.026, 0.026, 0.06, CC.poly),
      B(0, 0.075, -0.26, 0.012, 0.012, 0.012, CC.blue, 0, 0, true),
      B(0, -0.065, 0.01, 0.038, 0.09, 0.055, CC.poly, -0.42),
      B(0, 0.0, 0.10, 0.036, 0.05, 0.10, CC.dark)
    ]
  },
  mac10: {
    anchor: [0.155, -0.120, -0.26], kickScale: 0.8, kickBack: 0.9,
    muzzle: [0, 0.045, -0.50], right: [0.0, -0.058, -0.005], left: [0.0, -0.030, -0.38],
    boxes: [
      B(0, 0.010, -0.18, 0.058, 0.088, 0.30, CC.dark),
      B(0, 0.045, -0.40, 0.020, 0.020, 0.16, CC.metal),
      B(0, -0.100, -0.14, 0.044, 0.18, 0.070, CC.dark, 0.05, 0, false, true),
      B(0, -0.070, 0.01, 0.040, 0.09, 0.055, CC.poly, -0.42),
      B(0.030, 0.060, -0.10, 0.070, 0.014, 0.014, CC.steel)
    ]
  },
  nova: {
    anchor: [0.165, -0.125, -0.24], kickScale: 1.5, kickBack: 1.7,
    muzzle: [0, 0.046, -0.84], right: [0.0, -0.062, -0.015], left: [0.0, -0.035, -0.50],
    boxes: [
      B(0, 0.012, -0.20, 0.060, 0.086, 0.34, CC.wood2),
      B(0, 0.000, 0.06, 0.052, 0.060, 0.20, CC.wood),
      B(0, -0.038, 0.09, 0.040, 0.044, 0.15, CC.wood2),
      B(0, 0.046, -0.62, 0.030, 0.030, 0.40, CC.metal),
      B(0, -0.014, -0.58, 0.026, 0.026, 0.34, CC.dark),
      B(0, 0.008, -0.52, 0.055, 0.050, 0.16, CC.wood, 0, 0, false, false, true),
      B(0, -0.072, -0.02, 0.040, 0.10, 0.060, CC.wood2, -0.42)
    ]
  },
  ak47: {
    anchor: [0.170, -0.125, -0.22], kickScale: 1.1, kickBack: 1.2,
    muzzle: [0, 0.036, -0.94], right: [0.0, -0.072, -0.020], left: [0.0, -0.035, -0.52],
    boxes: [
      B(0, 0.010, -0.22, 0.056, 0.086, 0.34, CC.dark),
      B(0, -0.002, 0.05, 0.048, 0.058, 0.17, CC.wood),
      B(0, -0.030, 0.09, 0.038, 0.042, 0.13, CC.wood2),
      B(0, 0.012, -0.52, 0.052, 0.062, 0.20, CC.wood),
      B(0, 0.036, -0.74, 0.022, 0.022, 0.28, CC.metal),
      B(0, 0.066, -0.52, 0.018, 0.018, 0.16, CC.steel),
      B(0, 0.076, -0.86, 0.016, 0.050, 0.028, CC.dark),
      B(0, 0.036, -0.90, 0.030, 0.030, 0.05, CC.steel),
      B(0, -0.118, -0.20, 0.045, 0.15, 0.075, CC.dark, 0.26, 0, false, true),
      B(0, -0.078, -0.02, 0.040, 0.11, 0.060, CC.poly, -0.42),
      B(0, 0.085, -0.24, 0.020, 0.012, 0.10, CC.dark)
    ]
  },
  m4a4: {
    anchor: [0.170, -0.125, -0.22], kickScale: 0.95, kickBack: 1.05,
    muzzle: [0, 0.038, -0.96], right: [0.0, -0.070, -0.020], left: [0.0, -0.035, -0.50],
    boxes: [
      B(0, 0.012, -0.22, 0.052, 0.082, 0.36, CC.dark),
      B(0, 0.002, 0.05, 0.044, 0.058, 0.18, CC.poly),
      B(0, 0.020, -0.54, 0.050, 0.062, 0.20, CC.poly2),
      B(0, 0.038, -0.78, 0.020, 0.020, 0.26, CC.metal),
      B(0, 0.078, -0.32, 0.030, 0.040, 0.18, CC.poly2),
      B(0, 0.100, -0.24, 0.014, 0.014, 0.014, CC.blue, 0, 0, true),
      B(0, -0.112, -0.18, 0.042, 0.14, 0.070, CC.dark, 0.20, 0, false, true),
      B(0, -0.076, -0.01, 0.038, 0.10, 0.058, CC.poly, -0.42),
      B(0, 0.038, -0.93, 0.026, 0.026, 0.05, CC.steel)
    ]
  },
  awp: {
    anchor: [0.160, -0.125, -0.22], kickScale: 2.0, kickBack: 2.3,
    muzzle: [0, 0.042, -1.05], right: [0.0, -0.068, 0.0], left: [0.0, -0.040, -0.44],
    boxes: [
      B(0, 0.012, -0.26, 0.060, 0.085, 0.44, CC.olive),
      B(0, 0.000, 0.08, 0.050, 0.060, 0.20, CC.olive2),
      B(0, -0.032, 0.10, 0.038, 0.044, 0.15, CC.olive2),
      B(0, 0.042, -0.80, 0.026, 0.026, 0.34, CC.dark),
      B(0, 0.042, -1.00, 0.032, 0.032, 0.06, CC.steel),
      /* scope: tube sits on two mount posts that touch the receiver top */
      B(0, 0.072, -0.22, 0.020, 0.058, 0.024, CC.dark),
      B(0, 0.072, -0.40, 0.020, 0.058, 0.024, CC.dark),
      B(0, 0.108, -0.30, 0.038, 0.038, 0.32, CC.poly),
      B(0, 0.108, -0.47, 0.046, 0.046, 0.03, CC.dark),
      B(0, 0.108, -0.13, 0.046, 0.046, 0.03, CC.dark),
      B(0, 0.118, -0.49, 0.020, 0.020, 0.006, CC.blue, 0, 0, true),
      B(0, -0.105, -0.20, 0.045, 0.10, 0.080, CC.dark),
      B(0.045, 0.030, -0.10, 0.075, 0.016, 0.016, CC.steel),
      B(0, -0.072, 0.0, 0.040, 0.10, 0.060, CC.olive2, -0.42)
    ]
  }
};

var GREnadeColors = {
  he: 0x5a6a3c, flash: 0x8899aa, smoke: 0x556677, molly: 0xcc6a2a, decoy: 0x776655
};

/* Viewmodel placement tuning.  CS-like: compact gun in the LOWER-RIGHT corner,
   barrel pointing forward into the screen, hands gripping, nothing near the
   crosshair.  anchor = view-space grip position (x right, y up, z back).
   baseRy/baseRx turn the weapon slightly so we read its side profile.        */
var VM_TUNE = {
  pistol: { anchor: [0.240, -0.198, -0.435], baseRy: 0.15, baseRx: 0.00 },
  smg: { anchor: [0.250, -0.218, -0.445], baseRy: 0.17, baseRx: 0.01 },
  rifle: { anchor: [0.255, -0.228, -0.450], baseRy: 0.18, baseRx: 0.01 },
  shotgun: { anchor: [0.260, -0.238, -0.435], baseRy: 0.18, baseRx: 0.01 },
  sniper: { anchor: [0.245, -0.218, -0.465], baseRy: 0.15, baseRx: 0.00 },
  knife: { anchor: [0.225, -0.185, -0.370], baseRy: 0.12, baseRx: 0.02 }
};
var VM_SCALE = 0.66;

/* =========================== scratch objects =========================== */
var _eye = { x: 0, y: 0, z: 0 };
var _dir = { x: 0, y: 0, z: 0 };
var _mz = { x: 0, y: 0, z: 0 };
var _end = { x: 0, y: 0, z: 0 };
var _face = { yaw: 0, pitch: 0 };
var _t1 = [0, 0, 0];
var _t2 = [0, 0, 0];
var _ignore = [];
var _vmOpts = { rotX: 0, rotY: 0, alpha: 1, emissive: false, fog: false };
var _tmpF = { x: 0, y: 0, z: 0 };

/* =========================== math helpers =========================== */
function shotAngles(baseYaw, basePitch, spread, out) {
  if (spread > 0.00001) {
    var r = spread * Math.sqrt(Math.random());
    var th = Math.random() * Math.PI * 2;
    var dy = Math.cos(th) * r;
    var dp = Math.sin(th) * r;
    var cp = Math.cos(basePitch);
    if (cp < 0.2) cp = 0.2;
    out.yaw = baseYaw + dy / cp;
    out.pitch = basePitch + dp;
  } else {
    out.yaw = baseYaw;
    out.pitch = basePitch;
  }
  if (out.pitch > 1.5) out.pitch = 1.5;
  else if (out.pitch < -1.5) out.pitch = -1.5;
}

function spreadRad(a, w, d) {
  var base = (d.spread || 0) + (w.spread || 0);
  var cm = a.crouching ? (d.spreadCrouchMult || 0.75) : 1;
  base *= cm;
  var vx = a.vel ? a.vel.x : 0, vz = a.vel ? a.vel.z : 0;
  var spd = Math.sqrt(vx * vx + vz * vz);
  var ratio = spd / 4.8;
  if (ratio > 1) ratio = 1;
  var extra = (d.spreadMoving || 0) * ratio;
  if (a.onGround === false) extra += (d.spreadJump || 0);
  if (a.walking) extra *= 0.6;
  if (a.crouching) extra *= 0.8;
  if (d.zoom && w.zoom) {
    var zf = w.zoom > 1 ? 1 : w.zoom;
    var sm = d.scopedSpreadMult || 0.08;
    base *= (1 - zf) + zf * sm;
    extra *= (1 - zf) + zf * 0.3;
  }
  var total = base + extra;
  return total > 0.32 ? 0.32 : total;
}

function falloffMult(d, dist) {
  var f = d.rangeFalloff;
  if (!f || !(f.end > f.start)) return 1;
  if (dist <= f.start) return 1;
  if (dist >= f.end) return f.minMult;
  return 1 + (f.minMult - 1) * ((dist - f.start) / (f.end - f.start));
}

function computeMuzzle(eye, a, out) {
  dirFromYP(a.yaw, a.pitch, _tmpF);
  var rx = Math.cos(a.yaw), rz = -Math.sin(a.yaw);
  out.x = eye.x + _tmpF.x * 0.55 + rx * 0.14;
  out.y = eye.y + _tmpF.y * 0.55 - 0.08;
  out.z = eye.z + _tmpF.z * 0.55 + rz * 0.14;
}

/* =========================== audio / fx =========================== */
function playSound(name, a, vol, pos) {
  if (!name || !CS.Audio || typeof CS.Audio.play !== 'function') return;
  try {
    var o = { volume: vol === undefined ? 0.8 : vol };
    var p = pos || (a && a.pos);
    if (p) o.pos = p;
    CS.Audio.play(name, o);
  } catch (e) { /* audio must never break weapons */ }
}
function shake(amount) {
  if (!CS.Game || typeof CS.Game.shake !== 'function' || !(amount > 0)) return;
  try { CS.Game.shake(amount); } catch (e) { }
}
function notifyFired(a, d) {
  if (!CS.Game || typeof CS.Game.onWeaponFired !== 'function') return;
  try { CS.Game.onWeaponFired(a, d); } catch (e) { }
}

function emitMuzzleFlash(a, isPlayer) {
  var E = CS.Engine;
  if (!E || !E.drawBillboard) return;
  if (isPlayer) return; /* player sees the viewmodel flash */
  E.drawBillboard(_mz, 0.32, 0.32, 0xffd27a, 0.85, 3, true);
  if (CS.Particles) {
    CS.Particles.emit({
      pos: _mz, count: 2, dir: _tmpF, speed: 1.0, spread: 0.5,
      life: 0.28, size: 0.09, grow: 0.3, color: 0xb9c0c8, kind: 1,
      drag: 2.5, gravity: -0.4, fade: 0.7
    });
  }
}

function emitImpact(hit) {
  var p = hit && hit.point;
  if (!p) return;
  var soft = hit.normal && hit.normal.y > 0.55;
  if (CS.Particles) {
    if (soft) {
      CS.Particles.emit({
        pos: p, count: 5, dir: { x: 0, y: 1, z: 0 }, speed: 2.0, spread: 0.7,
        life: 0.45, size: 0.07, grow: 0.25, color: 0x6b5a44, kind: 1,
        drag: 2.2, gravity: 1.2, fade: 0.8
      });
    } else {
      CS.Particles.emit({
        pos: p, count: 5, dir: hit.normal || { x: 0, y: 1, z: 0 }, speed: 3.6, spread: 0.9,
        life: 0.30, size: 0.045, grow: 0, color: 0xffd08a, kind: 4,
        drag: 1.2, gravity: 6, fade: 1
      });
      CS.Particles.emit({
        pos: p, count: 2, dir: { x: 0, y: 1, z: 0 }, speed: 1.1, spread: 0.8,
        life: 0.35, size: 0.12, grow: 0.3, color: 0x9aa0a6, kind: 1,
        drag: 2, gravity: -0.2, fade: 0.6
      });
    }
  }
  playSound(soft ? 'impact_dirt' : 'impact_wall', null, 0.55, p);
}

function emitBlood(p, dir, head) {
  if (!p) return;
  if (CS.Particles) {
    CS.Particles.emit({
      pos: p, count: head ? 12 : 7, dir: dir, speed: 3.2, spread: 0.9,
      life: 0.40, size: 0.055, grow: 0.1, color: head ? 0xb02020 : 0x8a1414,
      kind: 4, drag: 2.0, gravity: 8, fade: 1
    });
  }
  var E = CS.Engine;
  if (E && E.drawBillboard) {
    E.drawBillboard(p, 0.20, 0.20, 0x8a1414, 0.55, 0, true);
  }
  playSound(head ? 'hit_head' : 'hit_flesh', null, 0.7, p);
}

/* =========================== viewmodel draw helpers =========================== */
function vmRot(x, y, z, ax, ay, out) {
  var ca = Math.cos(ax), sa = Math.sin(ax);
  var y1 = y * ca - z * sa;
  var z1 = y * sa + z * ca;
  var cb = Math.cos(ay), sb = Math.sin(ay);
  out[0] = x * cb + z1 * sb;
  out[1] = y1;
  out[2] = -x * sb + z1 * cb;
}
function vmBox(E, x, y, z, w, h, d, c, rx, ry, em) {
  _vmOpts.rotX = rx || 0;
  _vmOpts.rotY = ry || 0;
  _vmOpts.emissive = !!em;
  _vmOpts.alpha = 1;
  _vmOpts.fog = false;
  E.drawBox(x, y, z, w, h, d, c, _vmOpts);
}
/* Arm sleeves: one chunky forearm per hand that starts INSIDE the glove and
   runs down past the bottom screen edge, so hand+arm+gun read as one limb
   coming up from off-screen (classic CS composition). */
function drawVmSleeve(E, bx, by, bz, ax, ay, hand, side, sleeve) {
  var S = VM_SCALE;
  vmRot(hand[0] * S, hand[1] * S, hand[2] * S, ax, ay, _t1);
  var hx = bx + _t1[0], hy = by + _t1[1], hz = bz + _t1[2];
  vmBox(E, hx + side * 0.018 * S, hy - 0.155 * S, hz + 0.045 * S,
    0.105 * S, 0.380 * S, 0.100 * S, sleeve, 0.30, side * 0.08);
}
function drawVmHand(E, bx, by, bz, ax, ay, hand, side, glove) {
  var S = VM_SCALE;
  vmRot(hand[0] * S, hand[1] * S, hand[2] * S, ax, ay, _t1);
  /* slightly oversized glove so it visually wraps the grip / handguard */
  vmBox(E, bx + _t1[0], by + _t1[1], bz + _t1[2],
    0.078 * S, 0.092 * S, 0.110 * S, glove,
    ax * 0.5 + 0.22, ay * 0.5 + side * 0.08);
}

/* =========================== instance =========================== */
function makeInstance(id) {
  var d = DEFS[id];
  if (!d) return null;
  return {
    id: id, def: d,
    ammo: d.mag, reserve: d.reserve,
    cooldown: 0, reloading: 0, reloadTotal: 0,
    shotIndex: 0, spread: 0,
    recoilPitch: 0, recoilYaw: 0,
    kick: 0, bob: 0, bobPhase: 0,
    zoom: 0, zoomTarget: 0,
    drawTimer: 0, sinceFire: 999,
    swayX: 0, swayY: 0,
    prevYaw: 0, prevPitch: 0,
    muzzleT: 0, muzzleSeed: 0,
    swingT: 0, swingTotal: 0,
    ejectT: 0, pumpT: 0,
    botPull: 0, _inPlayed: false
  };
}

/* =========================== firing internals =========================== */
function fireShot(a, w, d) {
  var G = CS.Game;
  w.ammo--;
  w.cooldown = 60 / (d.rpm || 600);
  w.sinceFire = 0;
  w.lastShotAt = (G && G.time) || 0;

  /* --- recoil: push the aim along the per-weapon spray pattern --- */
  var pat = d.recoil && d.recoil.length ? d.recoil : [[0.01, 0]];
  var idx = w.shotIndex < pat.length ? w.shotIndex : pat.length - 1;
  var p = pat[idx];
  w.shotIndex++;
  var rm = (a.crouching ? (d.recoilCrouchMult || 0.7) : 1);
  if (a.onGround === false) rm *= 1.3;
  if (a.walking) rm *= 0.94;
  var dp = p[0] * rm, dyaw = p[1] * rm;
  a.pitch = clampPitch((a.pitch || 0) + dp);
  a.yaw = CS.angWrap((a.yaw || 0) + dyaw);
  w.recoilPitch += dp;
  w.recoilYaw += dyaw;

  /* --- bloom + view kick --- */
  w.spread = Math.min(d.bloomMax || 0, w.spread + (d.bloom || 0));
  w.kick = Math.min(1.9, w.kick + (d.kick || 0.4));
  w.muzzleT = 0.07;
  w.muzzleSeed = (w.muzzleSeed + 1) % 97;
  w.ejectT = 0.30;
  if (d.pumpTime) w.pumpT = d.pumpTime;

  shake(d.shake || 0.12);
  notifyFired(a, d);
  playSound(d.sound || 'shot_rifle', a, a.isBot ? 0.70 : 0.95);

  /* --- hitscan --- */
  var eye = eyeOf(a, _eye);
  computeMuzzle(eye, a, _mz);
  var isPlayer = !!(G && G.player === a);
  var pellets = d.pellets || 1;
  var spread = spreadRad(a, w, d);
  var aimErr = (a.ai && a.ai.aimError) || 0;
  if (a.isBot) {
    /* bots must not get free accuracy: their spray error is added in as spread */
    var rp = Math.abs(w.recoilPitch) * 0.25;
    if (rp > 0.05) rp = 0.05;
    spread += rp;
  }
  var maxRange = d.range || 100;
  var ignore = _ignore;
  ignore.length = 0;
  if (a.id !== undefined) ignore.push(a.id);

  emitMuzzleFlash(a, isPlayer);

  for (var i = 0; i < pellets; i++) {
    var s = spread;
    if (aimErr > 0) s += Math.random() * aimErr;
    shotAngles(a.yaw, a.pitch, s, _face);
    dirFromYP(_face.yaw, _face.pitch, _dir);
    var hit = null;
    if (G && typeof G.raycastAll === 'function') {
      try { hit = G.raycastAll(eye, _dir, maxRange, ignore); } catch (e) { hit = null; }
    }
    /* tracer (subtle for bots) */
    if (CS.Engine && CS.Engine.drawBeam) {
      if (!CS.Engine._beamList) CS.Engine._beamList = [];
      var end = hit && hit.point ? hit.point : _end;
      if (!(hit && hit.point)) {
        var lim = maxRange > 55 ? 55 : maxRange;
        _end.x = eye.x + _dir.x * lim;
        _end.y = eye.y + _dir.y * lim;
        _end.z = eye.z + _dir.z * lim;
      }
      CS.Engine.drawBeam(_mz, end, isPlayer ? 0.018 : 0.012,
        d.tracerColor || 0xffe08a, isPlayer ? 0.55 : 0.30);
    }
    if (hit && hit.type === 'actor' && hit.actor && hit.actor !== a) {
      applyActorHit(a, w, d, hit, isPlayer, i);
    } else if (hit && hit.type === 'world') {
      if (i < 3 || pellets === 1) emitImpact(hit);
    } else if (!hit) {
      /* near-miss whizz for the local player */
      var pl = G && G.player;
      if (pl && pl.alive && !isPlayer && pl.pos) {
        var pp = pl.pos;
        var wx = eye.x + _dir.x * 8 - pp.x;
        var wy = eye.y + _dir.y * 8 - (pp.y + num(pl.eyeHeight, 1.62));
        var wz = eye.z + _dir.z * 8 - pp.z;
        if (wx * wx + wy * wy + wz * wz < 36 && Math.random() < 0.35) {
          playSound('whizz', null, 0.35, { x: pp.x + wx, y: pp.y + 1.2, z: pp.z + wz });
        }
      }
    }
  }
}

function applyActorHit(a, w, d, hit, isPlayer, pelletIdx) {
  var G = CS.Game;
  var target = hit.actor;
  if (!target) return;
  var dist = num(hit.dist, 0);
  var fall = falloffMult(d, dist);
  var dmg = (d.damage || 20) * fall;
  var head = !!hit.headshot;
  if (head) dmg *= (d.hsMult || 3.5);
  var armorHit = !head && num(target.armor, 0) > 0;
  var hp = hit.point || target.pos;
  var handled = false;
  if (G && typeof G.damage === 'function') {
    try {
      /* let game.js handle health, armor, money, killfeed, blood and hit sfx */
      G.damage(target, dmg, {
        attacker: a,
        headshot: head,
        hitPos: hp,
        weaponName: d.name,
        dir: { x: _dir.x, y: _dir.y, z: _dir.z },
        armorPen: d.armorPen,
        penetration: d.id === 'awp' ? 0.95 : undefined
      });
      handled = true;
    } catch (e) { handled = false; }
  }
  if (!handled) {
    /* standalone fallback (fake/partial CS.Game): local feedback */
    emitBlood(hp, _dir, head);
    if (isPlayer && CS.HUD && typeof CS.HUD.hitmarker === 'function') {
      try { CS.HUD.hitmarker(head); } catch (e) { }
    }
  }
  if (armorHit) playSound('armor_hit', null, 0.50, hp);
}

function fireMelee(a, w, d) {
  var G = CS.Game;
  w.cooldown = 60 / (d.rpm || 120);
  w.sinceFire = 0;
  w.swingTotal = d.swingTime || 0.28;
  w.swingT = w.swingTotal;
  w.shotIndex++;
  w.kick = Math.min(1.4, w.kick + (d.kick || 0.2));
  playSound('knife_swing', a, a.isBot ? 0.55 : 0.8);
  shake(d.shake || 0.04);
  notifyFired(a, d);
  if (!G) return;
  var isPlayer = !!(G.player === a);
  var eye = eyeOf(a, _eye);
  var ignore = _ignore;
  ignore.length = 0;
  if (a.id !== undefined) ignore.push(a.id);
  var best = null, bestDist = 1e9;
  var arc = d.swingArc || 0.5;
  for (var k = -1; k <= 1; k++) {
    var yaw = a.yaw + k * arc;
    dirFromYP(yaw, a.pitch, _dir);
    var hit = null;
    if (typeof G.raycastAll === 'function') {
      try { hit = G.raycastAll(eye, _dir, d.range || 2.4, ignore); } catch (e) { hit = null; }
    }
    if (hit && hit.type === 'actor' && hit.actor && hit.actor !== a && hit.dist < bestDist) {
      bestDist = hit.dist;
      best = hit;
    } else if (!best && hit && hit.type === 'world' && k === 0) {
      emitImpact(hit);
    }
  }
  if (!best) return;
  var t = best.actor;
  var back = false;
  if (t.pos) {
    var vx = t.pos.x - a.pos.x, vz = t.pos.z - a.pos.z;
    var vl = Math.sqrt(vx * vx + vz * vz) || 1;
    var tfx = Math.sin(num(t.yaw, 0)), tfz = Math.cos(num(t.yaw, 0));
    back = (tfx * (vx / vl) + tfz * (vz / vl)) > 0.45;
  }
  var dmg = back ? (d.backstabDamage || 180) : (d.damage || 55);
  if (best.headshot && !back) dmg *= 1.5;
  var dirObj = { x: _dir.x, y: _dir.y, z: _dir.z };
  var hp = best.point || t.pos;
  var handled = false;
  if (typeof G.damage === 'function') {
    try {
      G.damage(t, dmg, {
        attacker: a, headshot: !!best.headshot,
        hitPos: hp, weaponName: d.name,
        dir: dirObj, armorPen: d.armorPen
      });
      handled = true;
    } catch (e) { handled = false; }
  }
  if (!handled) {
    emitBlood(hp, dirObj, !!best.headshot);
    if (isPlayer && CS.HUD && typeof CS.HUD.hitmarker === 'function') {
      try { CS.HUD.hitmarker(false); } catch (e) { }
    }
  }
  playSound('knife_hit', null, 0.7, hp);
}

/* =========================== public API =========================== */
var Weapons = CS.Weapons = {
  DEFS: DEFS,
  DEF_ORDER: ['glock', 'usp', 'p250', 'deagle', 'mp9', 'mac10', 'ak47', 'm4a4', 'nova', 'awp'],
  ALL_IDS: ['knife', 'glock', 'usp', 'p250', 'deagle', 'mp9', 'mac10', 'nova', 'ak47', 'm4a4', 'awp'],
  CATEGORIES: ['pistol', 'smg', 'rifle', 'shotgun', 'sniper', 'knife'],

  getDef: function (id) { return DEFS[id] || null; },
  killRewardOf: function (id) {
    var d = DEFS[id];
    return d ? (d.killReward || 300) : 300;
  },
  makeInstance: makeInstance,

  /* ---------- loadout / switching ---------- */
  give: function (a, id, opts) {
    if (!a || !DEFS[id]) return null;
    opts = opts || {};
    var d = DEFS[id];
    if (!a.slots) a.slots = { primary: null, secondary: null, knife: true };
    if (a.weapon && a.weapon.id === id && !opts.force) {
      if (opts.fullAmmo) { a.weapon.ammo = d.mag; a.weapon.reserve = d.reserve; }
      a.weapon.drawTimer = 0;
      a.weapon.zoom = 0;
      a.weapon.zoomTarget = 0;
      if (a._wcache) a._wcache[d.slot] = a.weapon;
      return a.weapon;
    }
    var w = makeInstance(id);
    a.weapon = w;
    if (d.slot === 'primary') a.slots.primary = id;
    else if (d.slot === 'secondary') a.slots.secondary = id;
    else a.slots.knife = true;
    w.drawTimer = 0;
    /* remember the live instance per slot so switching keeps ammo state */
    if (!a._wcache) a._wcache = {};
    a._wcache[d.slot] = w;
    a._fireHeld = false;
    return w;
  },

  switchTo: function (a, slot) {
    if (!a) return null;
    if (!a.slots) a.slots = { primary: null, secondary: null, knife: true };
    var s = a.slots, target = null, directId = null;
    if (slot === 'next' || slot === 'last') {
      var order = [];
      if (s.primary) order.push('primary');
      if (s.secondary) order.push('secondary');
      order.push('knife');
      var curSlot = a.weapon && a.weapon.def ? a.weapon.def.slot : 'knife';
      var idx = order.indexOf(curSlot);
      if (idx < 0) idx = 0;
      var n = order.length;
      target = order[slot === 'next' ? (idx + 1) % n : (idx - 1 + n) % n];
    } else if (slot === 'primary' || slot === 'secondary' || slot === 'knife') {
      target = slot;
    } else if (DEFS[slot]) directId = slot;
    if (directId) return this.give(a, directId);
    if (!target) return null;

    var id = target === 'primary' ? s.primary : (target === 'secondary' ? s.secondary : 'knife');
    if (!id) return null;

    /* holster the current gun (cancel its reload) and restore the cached slot gun */
    var cur = a.weapon;
    if (cur) {
      if (!a._wcache) a._wcache = {};
      if (cur.def) a._wcache[cur.def.slot] = cur;
      cur.reloading = 0;
      cur._inPlayed = false;
    }
    if (!a._wcache) a._wcache = {};
    var d = DEFS[id];
    var cached = a._wcache[target];
    if (cached && cached.id === id) {
      cached.drawTimer = d.drawTime;
      cached.cooldown = cached.cooldown > 0 ? cached.cooldown : 0;
      cached.reloading = 0;
      cached.zoom = 0;
      cached.zoomTarget = 0;
      cached._zoomWritten = undefined;
      cached.recoilPitch = 0;
      cached.recoilYaw = 0;
      cached.shotIndex = 0;
      a.weapon = cached;
      a._fireHeld = false;
      return cached;
    }
    var fresh = this.give(a, id, { force: true });
    if (fresh) fresh.drawTimer = d.drawTime;
    return fresh;
  },

  resetPlayerLoadout: function (a, team) {
    if (!a) return;
    var pistol = team === 'T' ? 'glock' : 'usp';
    if (!a.slots) a.slots = { primary: null, secondary: null, knife: true };
    a.slots.primary = null;
    a.slots.secondary = pistol;
    a.slots.knife = true;
    a.selectedGrenade = null;
    a._fireHeld = false;
    a.weapon = null;
    a._wcache = null;
    this.give(a, pistol, { draw: false, fullAmmo: true });
    if (a.weapon) {
      a.weapon.drawTimer = 0;
      a.weapon.zoom = 0;
      a.weapon.zoomTarget = 0;
    }
  },

  /* ---------- reloading ---------- */
  tryReload: function (a) {
    var w = a && a.weapon;
    if (!w || !w.def) return false;
    var d = w.def;
    if (d.slot === 'knife' || !(d.mag > 0)) return false;
    if (w.reloading > 0 || w.drawTimer > 0) return false;
    if (w.ammo >= d.mag || w.reserve <= 0) return false;
    w.reloadTotal = d.reloadTime || 1;
    w.reloading = w.reloadTotal;
    w._inPlayed = false;
    w.zoom = 0;
    w.zoomTarget = 0;
    playSound('reload_out', a, 0.65);
    return true;
  },
  reload: function (a) { return this.tryReload(a); },

  /* ---------- zoom / scope (awp) ---------- */
  toggleZoom: function (a) {
    var w = a && a.weapon;
    if (!w || !w.def || !w.def.zoom) return false;
    w.zoomTarget = w.zoomTarget ? 0 : 1;
    playSound('awp_zoom', a, 0.6);
    return !!w.zoomTarget;
  },
  toggleScope: function (a) { return this.toggleZoom(a); },
  setZoom: function (a, on) {
    var w = a && a.weapon;
    if (!w || !w.def || !w.def.zoom) return false;
    w.zoomTarget = on ? 1 : 0;
    playSound('awp_zoom', a, 0.5);
    return on;
  },
  isScoped: function (a) {
    var w = a && a.weapon;
    return !!(w && w.def && w.def.zoom && w.zoom > 0.5);
  },
  viewFov: function (a) {
    var w = a && a.weapon;
    if (!w || !w.def || !w.def.zoom) return 90;
    var f = 90 + ((w.def.zoom || 45) - 90) * clamp(w.zoom || 0, 0, 1);
    return f;
  },
  zoomState: function (a) {
    var w = a && a.weapon;
    return {
      zoom: w ? (w.zoom || 0) : 0,
      scoped: this.isScoped(a),
      canZoom: !!(w && w.def && w.def.zoom),
      fov: this.viewFov(a)
    };
  },

  /* ---------- firing ---------- */
  tryFire: function (a) {
    var G = CS.Game;
    if (!a || !a.alive || !G) return false;
    var w = a.weapon;
    if (!w || !w.def) return false;
    var d = w.def;
    var intent = a.intent || null;
    var wantFire = intent ? !!intent.wantFire : true;
    var prevHeld = !!a._fireHeld;
    a._fireHeld = wantFire;
    if (w.reloading > 0 || w.drawTimer > 0 || w.cooldown > 0) return false;

    /* semi-auto needs a fresh trigger pull (game.js holds wantFire while the
       mouse is down and calls us every frame; bots re-pull while holding).
       A direct call with no held-fire intent (test harness / scripted actors)
       is treated as an explicit trigger pull. */
    if (!d.auto && wantFire) {
      if (prevHeld) {
        var repull = false;
        if (a.isBot) {
          var now = num(G.time, 0);
          if (!w.botPull) w.botPull = now;
          if (now - w.botPull >= (d.holdRepull || 0.30)) {
            repull = true;
            w.botPull = now;
          }
        }
        if (!repull) return false;
      } else {
        w.botPull = num(G.time, 0);
      }
    }

    if (d.slot === 'knife') { fireMelee(a, w, d); return true; }
    if (!(d.mag > 0)) return false;
    if (w.ammo <= 0) {
      playSound('dry_fire', a, 0.55);
      w.cooldown = 0.22;
      w.sinceFire = 0;
      this.tryReload(a);
      return false;
    }
    fireShot(a, w, d);
    return true;
  },

  /* ---------- per-frame update ---------- */
  update: function (dt) {
    if (!(dt > 0) || dt > 0.5) dt = dt > 0.5 ? 0.5 : 1 / 60;
    var G = CS.Game;
    var actors = (G && G.actors) || null;
    if (!actors) return;
    for (var i = 0; i < actors.length; i++) {
      var a = actors[i];
      if (!a) continue;
      if (a.intent && !a.intent.wantFire) a._fireHeld = false;
      var w = a.weapon;
      if (!w || !w.def) continue;
      var d = w.def;

      if (w.cooldown > 0) { w.cooldown -= dt; if (w.cooldown < 0) w.cooldown = 0; }
      if (w.drawTimer > 0) { w.drawTimer -= dt; if (w.drawTimer < 0) w.drawTimer = 0; }
      w.sinceFire += dt;
      if (w.muzzleT > 0) { w.muzzleT -= dt; if (w.muzzleT < 0) w.muzzleT = 0; }
      if (w.swingT > 0) { w.swingT -= dt; if (w.swingT < 0) w.swingT = 0; }
      if (w.ejectT > 0) { w.ejectT -= dt; if (w.ejectT < 0) w.ejectT = 0; }
      if (w.pumpT > 0) { w.pumpT -= dt; if (w.pumpT < 0) w.pumpT = 0; }

      /* view kick decay */
      if (w.kick > 0) {
        w.kick -= dt * (d.kickRecover || 7);
        if (w.kick < 0) w.kick = 0;
      }
      /* bloom decay */
      if (w.spread > 0) {
        w.spread -= (d.bloomDecay || 0.08) * dt;
        if (w.spread < 0) w.spread = 0;
      }
      /* reset spray pattern after a pause */
      if (w.shotIndex > 0 && w.sinceFire > 0.85) w.shotIndex = 0;

      /* recoil recovery: aim smoothly returns toward the pre-spray point */
      if ((w.recoilPitch !== 0 || w.recoilYaw !== 0)) {
        var interval = 60 / (d.rpm || 600);
        if (w.sinceFire > interval * 1.15) {
          var k = 1 - Math.exp(-(d.recovery || 6.5) * dt);
          var dp = w.recoilPitch * k;
          var dyw = w.recoilYaw * k;
          w.recoilPitch -= dp;
          w.recoilYaw -= dyw;
          if (Math.abs(w.recoilPitch) < 1e-5) w.recoilPitch = 0;
          if (Math.abs(w.recoilYaw) < 1e-5) w.recoilYaw = 0;
          a.pitch = clampPitch((a.pitch || 0) - dp);
          a.yaw = CS.angWrap((a.yaw || 0) - dyw);
        }
      }

      /* reload timer */
      if (w.reloading > 0) {
        w.reloading -= dt;
        if (w.reloading > 0) {
          if (!w._inPlayed && w.reloadTotal > 0 &&
            (1 - w.reloading / w.reloadTotal) > 0.72) {
            w._inPlayed = true;
            playSound(d.boltReload ? 'reload_bolt' : 'reload_in', a, 0.65);
          }
        } else {
          w.reloading = 0;
          var need = d.mag - w.ammo;
          var take = need < w.reserve ? need : w.reserve;
          if (take > 0) { w.ammo += take; w.reserve -= take; }
        }
      }

      /* zoom scope easing.  game.js toggles w.zoom directly on right click, so
         detect an external write and adopt it as the new zoom target. */
      if (d.zoom) {
        if (w._zoomWritten === undefined || w.zoom !== w._zoomWritten) {
          w.zoomTarget = w.zoom > 0.5 ? 1 : 0;
        }
        var target = w.zoomTarget ? 1 : 0;
        if (CS.approach) w.zoom = CS.approach(w.zoom, target, 5.5, dt);
        else w.zoom += (target - w.zoom) * Math.min(1, dt * 8);
        if (w.zoom > 1) w.zoom = 1;
        if (w.zoom < 0) w.zoom = 0;
        w._zoomWritten = w.zoom;
      } else if (w.zoom) w.zoom = 0;

      /* viewmodel bob + mouse sway */
      var vx = a.vel ? a.vel.x : 0, vz = a.vel ? a.vel.z : 0;
      var spd = Math.sqrt(vx * vx + vz * vz);
      var sr = spd / 4.8; if (sr > 1) sr = 1;
      w.bobPhase += dt * (1.7 + 9 * sr);
      if (w.bobPhase > 1e6) w.bobPhase -= 1e6;
      if (w.prevYaw === undefined) w.prevYaw = a.yaw || 0;
      if (w.prevPitch === undefined) w.prevPitch = a.pitch || 0;
      var dYaw = CS.angDiff(a.yaw || 0, w.prevYaw);
      var dPit = (a.pitch || 0) - w.prevPitch;
      w.prevYaw = a.yaw || 0;
      w.prevPitch = a.pitch || 0;
      var lk = Math.min(1, dt * 12);
      w.swayX += (clamp(-dYaw * 5, -0.4, 0.4) - w.swayX) * lk;
      w.swayY += (clamp(-dPit * 5, -0.4, 0.4) - w.swayY) * lk;
    }
  },

  /* ---------- dynamic crosshair ---------- */
  spreadOf: function (a) {
    var w = a && a.weapon;
    if (!w || !w.def) return 0;
    if (w.def.slot === 'knife') return 0;
    var s = spreadRad(a, w, w.def);
    var norm = s / 0.13;
    if (norm > 1) norm = 1;
    if (norm < 0) norm = 0;
    return norm;
  },
  spreadRadians: function (a) {
    var w = a && a.weapon;
    if (!w || !w.def) return 0;
    return spreadRad(a, w, w.def);
  },

  /* ---------- HUD ---------- */
  hudInfo: function (a) {
    var w = a && a.weapon;
    if (!w || !w.def) {
      return { name: '-', ammo: 0, reserve: 0, reloading: false, progress: 0, reloadProgress: 0, melee: false, weaponId: null, zoom: 0 };
    }
    var d = w.def;
    var prog = 0;
    if (w.reloading > 0 && w.reloadTotal > 0) prog = clamp(1 - w.reloading / w.reloadTotal, 0, 1);
    return {
      name: d.name,
      ammo: Math.max(0, Math.round(w.ammo)),
      reserve: Math.max(0, Math.round(w.reserve)),
      reloading: w.reloading > 0,
      progress: prog,
      reloadProgress: prog,
      reloadTime: d.reloadTime,
      melee: d.slot === 'knife',
      weaponId: d.id,
      zoom: w.zoom || 0,
      scoped: !!(d.zoom && w.zoom > 0.5)
    };
  },

  /* ---------- first person viewmodel ---------- */
  drawViewmodel: function () {
    var E = CS.Engine;
    if (!E || !E.drawBox) return;
    var G = CS.Game;
    var a = G && G.player;
    if (!a || !a.alive) return;
    var w = a.weapon;
    if (!w || !w.def) return;
    var d = w.def;
    if (d.zoom && w.zoom > 0.55) return; /* scoped: HUD draws the scope overlay */

    var S = VM_SCALE;
    var m = MODELS[d.id] || MODELS.glock;
    var tune = VM_TUNE[d.buyCategory] || VM_TUNE.rifle;
    var base = tune.anchor;
    var sleeve = a.team === 'T' ? CC.sleeveT : CC.sleeveCT;
    var glove = CC.glove;

    var vx = a.vel ? a.vel.x : 0, vz = a.vel ? a.vel.z : 0;
    var spd = Math.sqrt(vx * vx + vz * vz);
    var sr = spd / 4.8; if (sr > 1) sr = 1;
    var bob = w.bobPhase || 0;
    var kick = w.kick || 0; if (kick > 2) kick = 2;
    var swayX = w.swayX || 0, swayY = w.swayY || 0;

    var ax = (tune.baseRx || 0) + kick * 0.40 * (m.kickScale || 1) + swayY * 0.35;
    var ay = (tune.baseRy || 0) + swayX * 0.35 + kick * 0.04;
    var ox = Math.sin(bob) * (0.004 + 0.008 * sr) + swayX * 0.016;
    var oy = -Math.abs(Math.cos(bob)) * (0.003 + 0.006 * sr) + swayY * 0.007;
    var oz = 0;
    if (a.walking) ox += Math.sin(bob * 1.4) * 0.004;

    /* grenade selected: lower the gun */
    var gren = a.selectedGrenade;
    if (gren) { oy -= 0.26; ax -= 0.52; oz += 0.04; }

    /* reload animation */
    var rlT = -1;
    if (w.reloading > 0 && w.reloadTotal > 0) rlT = 1 - w.reloading / w.reloadTotal;
    if (rlT >= 0) {
      var rlAmp = Math.sin(clamp(rlT * 1.1, 0, 1) * Math.PI);
      ax -= 0.62 * rlAmp;
      ay += 0.20 * rlAmp;
      oy -= 0.09 * rlAmp;
      oz += 0.03 * rlAmp;
    }

    /* draw / holster animation */
    if (w.drawTimer > 0 && d.drawTime > 0) {
      var dk = clamp(w.drawTimer / d.drawTime, 0, 1);
      oy -= dk * 0.30;
      ax -= dk * 0.95;
      oz += dk * 0.04;
    }
    if (w.zoom > 0.01) oy -= w.zoom * 0.20;

    /* knife swing */
    var swing = 0;
    if (w.swingT > 0 && w.swingTotal > 0) {
      var sp = clamp(1 - w.swingT / w.swingTotal, 0, 1);
      swing = Math.sin(sp * Math.PI);
      ax += swing * 0.45;
      ay += (sp - 0.35) * -1.7;
      oy += swing * 0.05;
    }

    var bx = base[0] + ox, by = base[1] + oy, bz = base[2] + oz;

    /* arms (sleeves) behind the gun */
    var right = m.right || [0, -0.06, 0];
    if (right) drawVmSleeve(E, bx, by, bz, ax, ay, right, 1, sleeve);
    if (m.left) drawVmSleeve(E, bx, by, bz, ax, ay, m.left, -1, sleeve);

    /* gun body */
    var boxes = m.boxes;
    for (var i = 0; i < boxes.length; i++) {
      var b = boxes[i];
      var lx = b.x * S, ly = b.y * S, lz = b.z * S;
      if (b.mag && rlT >= 0 && rlT < 0.72) {
        var md = Math.sin(clamp(rlT / 0.55, 0, 1) * Math.PI);
        ly -= 0.10 * md;
        lz += 0.04 * md;
      }
      if (b.pump && w.pumpT > 0) {
        var pp = 1 - w.pumpT / (d.pumpTime || 0.34);
        lz += 0.055 * Math.sin(clamp(pp, 0, 1) * Math.PI);
      }
      vmRot(lx, ly, lz, ax, ay, _t1);
      vmBox(E, bx + _t1[0], by + _t1[1], bz + _t1[2], b.w * S, b.h * S, b.d * S, b.c,
        b.rx + ax, b.ry + ay, b.em);
    }

    /* muzzle flash (chunky pixel boxes, emissive) */
    if (w.muzzleT > 0 && m.muzzle) {
      var mt = clamp(w.muzzleT / 0.07, 0, 1);
      vmRot(m.muzzle[0] * S, m.muzzle[1] * S, m.muzzle[2] * S, ax, ay, _t1);
      var mx = bx + _t1[0], my = by + _t1[1], mz = bz + _t1[2];
      var flick = 0.85 + 0.15 * (((w.muzzleSeed * 7) % 5) / 5);
      var fs = (0.075 + 0.065 * mt) * flick;
      vmBox(E, mx, my, mz, fs * 1.7, fs * 1.5, fs * 1.5, CC.hot, ax, ay, true);
      vmBox(E, mx, my, mz - 0.02, fs * 0.8, fs * 0.8, fs * 1.0, CC.ivory, ax, ay, true);
      vmBox(E, mx - fs * 0.7, my + fs * 0.55, mz, fs * 0.55, fs * 0.55, fs * 0.55, 0xffa83c, ax, ay, true);
    }

    /* shell casing */
    if (w.ejectT > 0) {
      var et = 1 - clamp(w.ejectT / 0.30, 0, 1);
      vmBox(E, bx + (0.055 + et * 0.20) * S, by + (0.055 + et * 0.09 - et * et * 0.11) * S,
        bz - 0.09 * S, 0.016 * S, 0.016 * S, 0.028 * S, CC.brass, et * 4, et * 2);
    }

    /* hands in front */
    if (right) drawVmHand(E, bx, by, bz, ax, ay, right, 1, glove);
    if (m.left) drawVmHand(E, bx, by, bz, ax, ay, m.left, -1, glove);

    /* grenade in hand when a nade is selected */
    if (gren) {
      vmRot(0.02 * S, -0.02 * S, -0.24 * S, ax, ay, _t1);
      var gc = GREnadeColors[gren] || 0x556677;
      vmBox(E, bx + _t1[0], by + _t1[1], bz + _t1[2], 0.072, 0.090, 0.072, gc, ax * 0.5, ay * 0.5);
      vmBox(E, bx + _t1[0], by + _t1[1] + 0.052, bz + _t1[2], 0.028, 0.024, 0.028, CC.steel, ax * 0.5, ay * 0.5);
    }
  }
};

/* guard the module entry points so a missing dependency can never crash a frame */
(function guardAll() {
  var names = ['give', 'switchTo', 'resetPlayerLoadout', 'tryReload', 'tryFire', 'update',
    'drawViewmodel', 'hudInfo', 'spreadOf', 'toggleZoom', 'setZoom', 'viewFov'];
  for (var i = 0; i < names.length; i++) {
    (function (name) {
      var fn = Weapons[name];
      if (typeof fn !== 'function') return;
      Weapons[name] = function () {
        try { return fn.apply(Weapons, arguments); }
        catch (e) {
          if (typeof console !== 'undefined' && console.error) console.error('[weapons] ' + name + ': ' + (e && e.stack || e));
          return (name === 'spreadOf' || name === 'viewFov' || name === 'setZoom' || name === 'toggleZoom') ? 0 : null;
        }
      };
    })(names[i]);
  }
})();

})(window.CS);
