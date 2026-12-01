/* =========================================================================
   grenades.js — CS-style thrown projectiles: HE / Flashbang / Smoke /
   Molotov / Decoy. Bounce physics, fuses, effects, smoke LOS blocking,
   fire areas and first-person viewmodel.
   Owned by: NADES.  Public API: CONTRACT.md §7.
   Loads after core/audio/map/weapons, before ai/hud/game, so CS.Game is
   only touched from inside functions (guarded).
   ========================================================================= */
(function (CS) {
'use strict';

if (!CS) {
  if (typeof console !== 'undefined') console.error('grenades.js: window.CS missing');
  return;
}

var N = CS.Nades = CS.Nades || {};

/* ============================ CONSTANTS ============================ */
var TYPES = ['he', 'flash', 'smoke', 'molly', 'decoy'];

var GRAVITY = -9.8 * 1.15;      /* m/s^2 */
var FULL_SPEED = 16.0;          /* m/s full throw */
var UNDERHAND_SPEED = 9.0;      /* m/s underhand */
var THROW_RADIUS = 0.08;        /* collision point offset */
var RESTITUTION = 0.42;
var FRICTION = 0.65;            /* tangential retention per bounce */
var ROLL_FRICTION = 3.4;        /* per second while rolling */
var FUSE_TIME = 1.6;
var SMOKE_RADIUS = 3.2;
var SMOKE_BLOCK_RADIUS = 2.9;
var SMOKE_LIFE = 18.0;
var FIRE_RADIUS = 3.6;
var FIRE_DMG_RADIUS = 3.0;
var FIRE_LIFE = 7.0;
var FIRE_TICK = 0.25;
var FIRE_TICK_DMG = 5.5;        /* ~22 dps */
var DECOY_LIFE = 15.0;
var MAX_LIVE = 64;
var MAX_BILLBOARDS = 220;

var TYPE_COLORS = {
  he: 0x3f5a2e,
  flash: 0x9aa2ad,
  smoke: 0x6f7d3c,
  molly: 0xb35a22,
  decoy: 0xd8b53c
};
var TYPE_GLOW = {
  he: 0x9ad44a,
  flash: 0xffffff,
  smoke: 0xaab8c8,
  molly: 0xff8830,
  decoy: 0xffdd55
};

/* ============================ PUBLIC DATA ============================ */
N.PRICES = { he: 300, flash: 200, smoke: 300, molly: 400, decoy: 50 };
N.TYPES = TYPES;
N.NAMES = {
  he: 'HE Grenade',
  flash: 'Flashbang',
  smoke: 'Smoke Grenade',
  molly: 'Molotov',
  decoy: 'Decoy'
};
N.stats = { live: 0, smokes: 0, fires: 0, decoys: 0 };

/* ============================ INTERNAL STATE ============================ */
var live = [];       /* projectile objects */
var smokes = [];     /* {pos, radius, until, born, ...} */
var fires = [];      /* {pos, radius, born, until, attacker, ...} */
var effects = [];    /* transient additive billboards (explosions/flashes) */
var time0 = 0;       /* fallback clock when CS.Game.time missing */
N.throwAnim = 0;     /* 0..1 viewmodel raise/throw animation (also public) */

/* live arrays are public handles (contents: CONTRACT §7 shapes) */
N.live = live;
N.smokes = smokes;
N.fires = fires;

/* scratched temporaries (reused; core clones everything it keeps) */
var _o = { x: 0, y: 0, z: 0 };
var _d = { x: 0, y: 0, z: 0 };
var _bp = { x: 0, y: 0, z: 0 };
var _boxOpts = { rotY: 0, rotX: 0, emissive: 0, fog: true };
var _vmOpts = { rotY: 0, rotX: 0, fog: false };
var budget = MAX_BILLBOARDS;

/* ============================ SMALL UTILS ============================ */
function nowTime() {
  var G = CS.Game;
  if (G && typeof G.time === 'number' && isFinite(G.time)) return G.time;
  return time0;
}
function vlen3(v) { return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z); }
function hvlen(v) { return Math.sqrt(v.x * v.x + v.z * v.z); }
function clampf(v, a, b) { return v < a ? a : (v > b ? b : v); }
function sstep(x) { x = clampf(x, 0, 1); return x * x * (3 - 2 * x); }
function dirAngles(yaw, pitch) {
  if (CS.dirFromAngles) return CS.dirFromAngles(yaw, pitch);
  var cp = Math.cos(pitch || 0);
  return { x: Math.sin(yaw || 0) * cp, y: Math.sin(pitch || 0), z: Math.cos(yaw || 0) * cp };
}
function rnd(a, b) { return (CS.rand ? CS.rand(a, b) : a + Math.random() * (b - a)); }
function raycast(o, d, maxDist) {
  var C = CS.Collide;
  if (!C || !C.raycast) return null;
  try { return C.raycast(o, d, maxDist); } catch (e) { return null; }
}
function groundBelow(x, z, fromY) {
  var C = CS.Collide;
  if (C && C.groundY) {
    var gy = C.groundY(x, z, fromY);
    if (gy > -1e8) return gy;
    return -Infinity;
  }
  return 0;
}
function groundUnder(pos) {
  var gy = groundBelow(pos.x, pos.z, pos.y + 0.12);
  if (!isFinite(gy)) gy = pos.y < 2 ? 0 : pos.y;
  return gy;
}
function snd(name, pos, vol, rate) {
  var A = CS.Audio;
  if (!A || !A.play) return;
  var o = { volume: vol === undefined ? 1 : vol };
  if (pos) o.pos = { x: pos.x, y: pos.y, z: pos.z };
  if (rate) o.rate = rate;
  try { A.play(name, o); } catch (e) { }
}
function emit(o) {
  try { if (CS.Particles && CS.Particles.emit) CS.Particles.emit(o); } catch (e) { }
}
function addEffect(pos, life, kind, size, grow, color, alpha) {
  effects.push({
    pos: { x: pos.x, y: pos.y, z: pos.z }, born: nowTime(), life: life,
    kind: kind, size: size, grow: grow, color: color, alpha: alpha === undefined ? 0.9 : alpha
  });
}
function addEffectAt(x, y, z, life, kind, size, grow, color, alpha) {
  effects.push({
    pos: { x: x, y: y, z: z }, born: nowTime(), life: life,
    kind: kind, size: size, grow: grow, color: color, alpha: alpha === undefined ? 0.9 : alpha
  });
}
/* segment(x,z) -> sphere distance test, allocation free */
function segSphere(ax, ay, az, bx, by, bz, cx, cy, cz, r) {
  var dx = bx - ax, dy = by - ay, dz = bz - az;
  var len2 = dx * dx + dy * dy + dz * dz;
  var t = 0;
  if (len2 > 1e-8) {
    t = ((cx - ax) * dx + (cy - ay) * dy + (cz - az) * dz) / len2;
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
  }
  var px = ax + dx * t - cx, py = ay + dy * t - cy, pz = az + dz * t - cz;
  return (px * px + py * py + pz * pz) <= r * r;
}

/* ============================ INVENTORY API ============================ */
N.give = function (actor, type, n) {
  if (!actor || !type || TYPES.indexOf(type) < 0) return;
  if (!actor.grenades) actor.grenades = {};
  for (var i = 0; i < TYPES.length; i++) {
    if (typeof actor.grenades[TYPES[i]] !== 'number') actor.grenades[TYPES[i]] = 0;
  }
  var add = (n === undefined || n === null) ? 1 : n;
  actor.grenades[type] = Math.max(0, Math.min(4, (actor.grenades[type] || 0) + add));
};

N.select = function (actor, type) {
  if (!actor || !type) return false;
  if (!actor.grenades || !(actor.grenades[type] > 0)) return false;
  actor.selectedGrenade = type;
  N.throwAnim = 1;              /* raise/pin-pull animation */
  return true;
};

N.hasSelected = function (actor) {
  return !!(actor && actor.selectedGrenade && actor.grenades &&
    actor.grenades[actor.selectedGrenade] > 0);
};

N.hudInfo = function (actor) {
  if (!actor) return { selected: null, counts: {} };
  return { selected: actor.selectedGrenade || null, counts: actor.grenades || {} };
};

/* ============================ THROWING ============================ */
function makeProjectile(actor, type, underhand) {
  var eye = actor.pos.y + (actor.eyeHeight === undefined ? 1.62 : actor.eyeHeight);
  var d = dirAngles(actor.yaw || 0, actor.pitch || 0);
  var speed = underhand ? UNDERHAND_SPEED : FULL_SPEED;
  var av = actor.vel || { x: 0, y: 0, z: 0 };
  var inherit = underhand ? 0.45 : 0.3;

  var vx = d.x * speed + (av.x || 0) * inherit;
  var vy = d.y * speed + (av.y || 0) * 0.2 + (underhand ? 0.9 : 1.9);
  var vz = d.z * speed + (av.z || 0) * inherit;
  /* keep throws sane if owner is boosted */
  var hm = Math.sqrt(vx * vx + vz * vz);
  if (hm > 22) { var k = 22 / hm; vx *= k; vz *= k; }

  var px = actor.pos.x + d.x * 0.26;
  var py = eye - 0.06 + d.y * 0.26;
  var pz = actor.pos.z + d.z * 0.26;
  if (py < 0.22) py = 0.22;
  /* never spawn inside world geometry (hugging a wall) */
  if (CS.Collide && CS.Collide.pointSolid) {
    try {
      if (CS.Collide.pointSolid(px, py, pz)) { px = actor.pos.x; py = eye; pz = actor.pos.z; }
    } catch (e) { }
  }

  return {
    type: type,
    pos: { x: px, y: py, z: pz },
    vel: { x: vx, y: vy, z: vz },
    spin: { x: rnd(-9, 9), y: rnd(-9, 9), z: rnd(-9, 9) },
    rot: { x: 0, y: rnd(0, 6.283), z: 0 },
    age: 0,
    bounces: 0,
    onGround: false,
    active: false,
    ignited: false,
    dead: false,
    attacker: actor,
    ownerId: actor.id === undefined ? -1 : actor.id,
    underhand: !!underhand,
    nextShot: 0,
    until: 0,
    trailT: 0
  };
}

N.throwSelected = function (actor, underhand) {
  if (!actor || !actor.grenades) return false;
  var type = actor.selectedGrenade;
  if (!type || !(actor.grenades[type] > 0)) return false;
  if (live.length >= MAX_LIVE) return false;

  actor.grenades[type] = actor.grenades[type] - 1;
  if (actor.grenades[type] < 0) actor.grenades[type] = 0;
  /* throwing cancels the grenade selection -> caller restores the weapon */
  actor.selectedGrenade = null;

  var p = makeProjectile(actor, type, underhand);
  live.push(p);
  N.throwAnim = 1;
  snd('pin_pull', actor.pos, 0.7);
  snd('grenade_throw', actor.pos, 0.9);
  if (CS.Game && typeof CS.Game.onGrenadeThrown === 'function') {
    try { CS.Game.onGrenadeThrown(actor, type); } catch (e) { }
  }
  updateStats();
  return true;
};

/* ============================ PHYSICS ============================ */
function handleImpact(p, n, impact, t) {
  var pos = p.pos;
  if (impact > 1.1) {
    p.bounces++;
    snd('grenade_bounce', pos, Math.min(1, impact / 9), rnd(0.9, 1.1));
    if (impact > 4.5) {
      emit({
        pos: pos, count: 3, dir: { x: n.x, y: n.y + 0.6, z: n.z }, speed: 1.2,
        spread: 0.8, life: 0.35, size: 0.06, grow: 0.2, color: 0xa8a8a8,
        kind: 0, drag: 3, gravity: 2
      });
    }
  }
  if (p.type === 'molly' && !p.ignited) {
    /* break on the first solid surface; low vertical speed counts too */
    if (n.y > 0.55 || impact < 2.2) { igniteMolly(p, t); return; }
  }
}

function stepProjectile(p, dt, t) {
  p.age += dt;
  if (p.dead) return;

  if (p.type === 'he' || p.type === 'flash' || p.type === 'smoke') {
    if (p.age >= FUSE_TIME) { detonate(p, t); return; }
  }
  if (p.type === 'molly' && !p.onGround && p.age > 4) { igniteMolly(p, t); return; }

  if (p.onGround) {
    if (p.vel.y < 0) p.vel.y = 0;
  } else {
    p.vel.y += GRAVITY * dt;
  }

  p.rot.x += p.spin.x * dt;
  p.rot.y += p.spin.y * dt;
  p.rot.z += p.spin.z * dt;

  var speed = vlen3(p.vel);
  var steps = Math.max(1, Math.min(8, Math.ceil(speed * dt / 0.07)));
  var h = dt / steps;
  for (var s = 0; s < steps; s++) {
    var dx = p.vel.x * h, dy = p.vel.y * h, dz = p.vel.z * h;
    var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dist < 1e-8) continue;
    var nx = dx / dist, ny = dy / dist, nz = dz / dist;
    _o.x = p.pos.x; _o.y = p.pos.y; _o.z = p.pos.z;
    _d.x = nx; _d.y = ny; _d.z = nz;
    var hit = raycast(_o, _d, dist + THROW_RADIUS);
    if (hit && hit.hit) {
      var move = hit.dist - THROW_RADIUS;
      if (move < 0) move = 0;
      p.pos.x = _o.x + nx * move;
      p.pos.y = _o.y + ny * move;
      p.pos.z = _o.z + nz * move;
      var n = hit.normal;
      var vn = p.vel.x * n.x + p.vel.y * n.y + p.vel.z * n.z;
      var impact = vn < 0 ? -vn : 0;
      p.pos.x += n.x * 0.004;
      p.pos.y += n.y * 0.004;
      p.pos.z += n.z * 0.004;
      if (vn < 0) {
        var e = impact > 1.0 ? RESTITUTION : 0;
        var vnOut = -vn * e;
        var tx = p.vel.x - n.x * vn;
        var ty = p.vel.y - n.y * vn;
        var tz = p.vel.z - n.z * vn;
        p.vel.x = n.x * vnOut + tx * FRICTION;
        p.vel.y = n.y * vnOut + ty * FRICTION;
        p.vel.z = n.z * vnOut + tz * FRICTION;
      }
      p.onGround = n.y > 0.6;
      if (p.onGround && p.vel.y < 0) p.vel.y = 0;
      handleImpact(p, n, impact, t);
      if (p.dead) return;
    } else {
      p.pos.x += dx;
      p.pos.y += dy;
      p.pos.z += dz;
    }
  }

  /* fallback floor (no collision world / tunnelled through) */
  if (p.pos.y < THROW_RADIUS) {
    var fallSp = p.vel.y < 0 ? -p.vel.y : 0;
    p.pos.y = THROW_RADIUS;
    if (p.vel.y < 0) {
      p.vel.y = -p.vel.y * RESTITUTION;
      p.vel.x *= FRICTION;
      p.vel.z *= FRICTION;
      p.onGround = true;
      if (fallSp > 1.2) snd('grenade_bounce', p.pos, Math.min(1, fallSp / 9), rnd(0.9, 1.1));
      handleImpact(p, { x: 0, y: 1, z: 0 }, fallSp, t);
      if (p.dead) return;
    }
  }

  /* support check: grenade rolled off a ledge? */
  if (p.onGround) {
    var gy = groundBelow(p.pos.x, p.pos.z, p.pos.y + 0.06);
    if (!(gy > p.pos.y - 0.3)) p.onGround = false;
    if (p.onGround) {
      var hv = hvlen(p.vel);
      if (hv > 0) {
        var fr = 1 - ROLL_FRICTION * dt;
        if (fr < 0) fr = 0;
        p.vel.x *= fr;
        p.vel.z *= fr;
        hv = hvlen(p.vel);
        if (hv < 0.22) { p.vel.x = 0; p.vel.z = 0; hv = 0; }
        p.rot.z += hv * dt * 5;
      }
      if (p.vel.y > 0) p.vel.y = 0;
    }
  }

  if (p.type === 'molly' && p.onGround && !p.ignited) { igniteMolly(p, t); return; }

  if (p.type === 'decoy' && !p.active && p.onGround && p.age > 0.15 && hvlen(p.vel) < 0.7) {
    activateDecoy(p, t);
  }
}

/* ============================ DETONATION ============================ */
function detonate(p, t) {
  p.dead = true;
  if (p.type === 'he') explodeHE(p, t);
  else if (p.type === 'flash') popFlash(p, t);
  else if (p.type === 'smoke') popSmoke(p, t);
}

function explodeHE(p, t) {
  var pos = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
  /* game.applyExplosion already plays a 3D 'explosion'; layer ours slightly
     lower so the blast stays single-peak but gets extra body. */
  snd('explosion', pos, 0.6, rnd(0.96, 1.04));
  var G = CS.Game;
  if (G && G.applyExplosion) {
    try {
      G.applyExplosion(pos, {
        radius: 6.5, damage: 98, attacker: p.attacker, weaponName: 'HE Grenade'
      });
    } catch (e) { }
  }
  if (G && G.shake) { try { G.shake(0.9); } catch (e) { } }
  /* fire burst */
  emit({
    pos: pos, count: 26, dir: { x: 0, y: 1, z: 0 }, speed: 9, spread: 1.25,
    life: 0.55, size: 0.45, grow: 1.6, color: 0xff8a2a, kind: 2, drag: 2.2, gravity: -1.2
  });
  emit({
    pos: pos, count: 12, dir: { x: 0, y: 1, z: 0 }, speed: 4, spread: 1.0,
    life: 0.3, size: 0.7, grow: 2.4, color: 0xfff0c0, kind: 3, drag: 1.5, gravity: 0
  });
  emit({
    pos: pos, count: 16, dir: { x: 0, y: 1, z: 0 }, speed: 3.4, spread: 0.9,
    life: 1.6, size: 0.55, grow: 1.1, color: 0x6a6a6a, kind: 1, drag: 2.6, gravity: -0.5
  });
  addEffect(pos, 0.5, 3, 4.6, 6.0, 0xffcc66, 0.95);
  /* HE explosion destroys decoys within its radius */
  N.damageProjectileAt(pos, 6.5);
}

function popFlash(p, t) {
  var pos = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
  snd('flash_pop', pos, 1);
  var G = CS.Game;
  if (G && G.applyFlash) {
    try { G.applyFlash(p.attacker, pos, { maxDuration: 3.4, radius: 18 }); } catch (e) { }
  }
  if (G && G.shake) { try { G.shake(0.12); } catch (e) { } }
  emit({
    pos: pos, count: 14, dir: { x: 0, y: 1, z: 0 }, speed: 3, spread: 1,
    life: 0.28, size: 0.9, grow: 3.2, color: 0xffffff, kind: 3, drag: 2, gravity: 0
  });
  emit({
    pos: pos, count: 10, dir: { x: 0, y: 1, z: 0 }, speed: 1.6, spread: 0.8,
    life: 0.7, size: 0.4, grow: 1.2, color: 0xd8dde8, kind: 1, drag: 2.4, gravity: 0.4
  });
  addEffect(pos, 0.38, 3, 3.0, 5.5, 0xffffff, 1.0);
}

function popSmoke(p, t) {
  var pos = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
  var gy = groundUnder(pos);
  if (isFinite(gy) && gy > pos.y - 6) pos.y = gy;
  snd('smoke_pop', pos, 0.85);
  smokes.push({
    pos: { x: pos.x, y: pos.y, z: pos.z },
    radius: 0.2,
    maxRadius: SMOKE_RADIUS,
    born: t,
    until: t + SMOKE_LIFE,
    nextHiss: t + 0.35,
    seed: rnd(0, 10)
  });
  emit({
    pos: pos, count: 22, dir: { x: 0, y: 0.6, z: 0 }, speed: 2.8, spread: 1.1,
    life: 1.4, size: 0.85, grow: 2.9, color: 0xb9bec6, kind: 1, drag: 2.2, gravity: -0.6
  });
  addEffectAt(pos.x, pos.y + 0.4, pos.z, 0.45, 0, 2.2, 2.5, 0xc8cdd4, 0.35);
}

/* ============================ MOLLY / FIRE ============================ */
function igniteMolly(p, t) {
  p.dead = true;
  var gy = groundUnder(p.pos);
  if (!isFinite(gy)) gy = p.pos.y < 2 ? 0 : p.pos.y;
  var pos = { x: p.pos.x, y: gy, z: p.pos.z };
  fires.push({
    pos: pos,
    radius: FIRE_RADIUS,
    born: t,
    until: t + FIRE_LIFE,
    attacker: p.attacker,
    nextTick: t + FIRE_TICK,
    nextCrackle: t + 0.08,
    nextEmit: t,
    seed: rnd(0, 10)
  });
  snd('fire_crackle', pos, 0.9, rnd(0.9, 1.1));
  emit({
    pos: pos, count: 18, dir: { x: 0, y: 1, z: 0 }, speed: 3.4, spread: 1.0,
    life: 0.55, size: 0.4, grow: 1.6, color: 0xff7a1a, kind: 2, drag: 2.2, gravity: -1.6
  });
  emit({
    pos: pos, count: 8, dir: { x: 0, y: 1, z: 0 }, speed: 2.0, spread: 0.9,
    life: 0.6, size: 0.25, grow: 0.9, color: 0xffc050, kind: 3, drag: 1.8, gravity: -1
  });
  addEffectAt(pos.x, pos.y + 0.5, pos.z, 0.4, 2, 1.6, 2.6, 0xff9a30, 0.7);
}

function applyFireDamage(f) {
  var G = CS.Game;
  if (!G || !G.damage || !G.actors) return;
  var r2 = FIRE_DMG_RADIUS * FIRE_DMG_RADIUS;
  for (var i = 0; i < G.actors.length; i++) {
    var a = G.actors[i];
    if (!a || a.alive === false || !a.pos) continue;
    var dx = a.pos.x - f.pos.x, dz = a.pos.z - f.pos.z;
    if (dx * dx + dz * dz > r2) continue;
    if (Math.abs((a.pos.y || 0) - f.pos.y) > 2.4) continue;
    try {
      G.damage(a, FIRE_TICK_DMG, {
        attacker: f.attacker,
        weaponName: 'Molotov',
        isFire: true,
        hitPos: { x: a.pos.x, y: a.pos.y + 0.6, z: a.pos.z }
      });
    } catch (e) { }
  }
}

function updateFires(t) {
  for (var i = fires.length - 1; i >= 0; i--) {
    var f = fires[i];
    if (t >= f.until) { fires.splice(i, 1); continue; }
    while (t >= f.nextTick && f.nextTick < f.until) {
      f.nextTick += FIRE_TICK;
      applyFireDamage(f);
    }
    if (t >= f.nextCrackle) {
      snd('fire_crackle', f.pos, 0.62, rnd(0.88, 1.18));
      f.nextCrackle = t + rnd(0.3, 0.52);
    }
    if (t >= f.nextEmit) {
      f.nextEmit = t + 0.075;
      emit({
        pos: { x: f.pos.x + rnd(-2.4, 2.4), y: f.pos.y + 0.08, z: f.pos.z + rnd(-2.4, 2.4) },
        count: 1, dir: { x: rnd(-0.3, 0.3), y: 1, z: rnd(-0.3, 0.3) }, speed: 1.6,
        spread: 0.5, life: 0.5, size: 0.22, grow: 0.9,
        color: rnd(0, 1) < 0.3 ? 0xffd070 : 0xff7020, kind: 2, drag: 1.2, gravity: -2
      });
      if (Math.random() < 0.16) {
        emit({
          pos: { x: f.pos.x + rnd(-2, 2), y: f.pos.y + 0.3, z: f.pos.z + rnd(-2, 2) },
          count: 1, dir: { x: 0, y: 1, z: 0 }, speed: 1.2, spread: 0.4,
          life: 0.9, size: 0.08, grow: 0, color: 0xffb050, kind: 3, drag: 0.4, gravity: -1.4
        });
      }
    }
  }
}

/* ============================ SMOKE ============================ */
function updateSmokes(t) {
  for (var i = smokes.length - 1; i >= 0; i--) {
    var s = smokes[i];
    if (t >= s.until) { smokes.splice(i, 1); continue; }
    var age = t - s.born;
    s.radius = s.maxRadius * sstep(age / 0.6);
    if (s.radius < 0.2) s.radius = 0.2;
    if (t >= s.nextHiss) {
      snd('smoke_hiss', s.pos, 0.5, rnd(0.9, 1.1));
      s.nextHiss = t + rnd(0.45, 0.7);
    }
  }
}

/* ============================ DECOY ============================ */
function activateDecoy(p, t) {
  if (p.active || p.dead) return;
  p.active = true;
  p.until = t + DECOY_LIFE;
  p.nextShot = t + 0.18;
  addEffectAt(p.pos.x, p.pos.y + 0.14, p.pos.z, 0.3, 3, 0.3, 0.5, 0xffee88, 0.8);
}

function fizzleDecoy(p, t) {
  if (p.dead) return;
  p.dead = true;
  snd('smoke_pop', p.pos, 0.32, rnd(0.9, 1.2));
  emit({
    pos: p.pos, count: 5, dir: { x: 0, y: 1, z: 0 }, speed: 1.2, spread: 0.9,
    life: 0.45, size: 0.3, grow: 0.8, color: 0x8a8f96, kind: 1, drag: 2.2, gravity: -0.5
  });
  addEffectAt(p.pos.x, p.pos.y + 0.1, p.pos.z, 0.2, 3, 0.4, 0.6, 0xff6622, 0.7);
}

function updateDecoy(p, t) {
  if (p.type !== 'decoy') return;
  if (!p.active) {
    if (p.age > 6) activateDecoy(p, t);       /* safety: never rests */
    if (p.age > 20 && !p.active) { p.dead = true; return; }
    return;
  }
  if (t >= p.until || p.age > 22) { fizzleDecoy(p, t); return; }
  if (t >= p.nextShot) {
    snd('decoy_shot', p.pos, 0.85, rnd(0.94, 1.06));
    if (Math.random() < 0.35) snd('shot_rifle', p.pos, 0.6, rnd(0.94, 1.06));
    addEffectAt(p.pos.x, p.pos.y + 0.16, p.pos.z, 0.08, 3, 0.32, 0.5, 0xffcc55, 0.85);
    p.nextShot = t + rnd(0.6, 1.2);
  }
}

/* hook: game.js/AI may call this when a shot is fired nearby so decoys echo it */
N.onWeaponFired = function (actor, def) {
  if (!actor || !actor.pos) return;
  var t = nowTime();
  for (var i = 0; i < live.length; i++) {
    var p = live[i];
    if (p.type !== 'decoy' || !p.active || p.dead) continue;
    var dx = p.pos.x - actor.pos.x, dy = p.pos.y - actor.pos.y, dz = p.pos.z - actor.pos.z;
    if (dx * dx + dy * dy + dz * dz > 900) continue;   /* 30m */
    if (t < p.nextShot - 0.25) continue;
    p.nextShot = Math.min(p.nextShot, t + 0.08);
  }
};

/* ============================ PROJECTILE DAMAGE HOOK ============================ */
/* Destroy decoys within radius; used by bullets (game.js) and the HE blast. */
N.damageProjectileAt = function (pos, radius) {
  if (!pos) return 0;
  var r = radius === undefined ? 2.0 : radius;
  var r2 = r * r;
  var t = nowTime();
  var n = 0;
  for (var i = 0; i < live.length; i++) {
    var p = live[i];
    if (p.dead || p.type !== 'decoy') continue;
    var dx = p.pos.x - pos.x, dy = p.pos.y - pos.y, dz = p.pos.z - pos.z;
    if (dx * dx + dy * dy + dz * dz > r2) continue;
    fizzleDecoy(p, t);
    n++;
  }
  if (n) updateStats();
  return n;
};

/* ============================ MAIN UPDATE ============================ */
function compactLive() {
  var w = 0;
  for (var i = 0; i < live.length; i++) {
    if (!live[i].dead) live[w++] = live[i];
  }
  live.length = w;
}

function updateEffects(t) {
  for (var i = effects.length - 1; i >= 0; i--) {
    if (t >= effects[i].born + effects[i].life) effects.splice(i, 1);
  }
}

function updateStats() {
  var n = 0, decoys = 0;
  for (var i = 0; i < live.length; i++) {
    if (live[i].dead) continue;
    n++;
    if (live[i].type === 'decoy') decoys++;
  }
  N.stats.live = n;
  N.stats.smokes = smokes.length;
  N.stats.fires = fires.length;
  N.stats.decoys = decoys;
}

N.update = function (dt) {
  dt = dt || 0;
  if (dt > 0.05) dt = 0.05;      /* clamp hitches so nothing tunnels */
  if (dt < 0) dt = 0;
  var G = CS.Game;
  var hasGameTime = !!(G && typeof G.time === 'number' && isFinite(G.time));
  if (!hasGameTime) time0 += dt;
  var t = nowTime();

  if (N.throwAnim > 0) {
    N.throwAnim -= dt * 3.2;
    if (N.throwAnim < 0) N.throwAnim = 0;
  }

  for (var i = 0; i < live.length; i++) {
    var p = live[i];
    if (p.dead) continue;
    stepProjectile(p, dt, t);
    if (!p.dead) updateDecoy(p, t);
  }
  compactLive();
  updateFires(t);
  updateSmokes(t);
  updateEffects(t);
  updateStats();
};

N.clear = function () {
  live.length = 0;
  smokes.length = 0;
  fires.length = 0;
  effects.length = 0;
  N.throwAnim = 0;
  time0 = 0;
  updateStats();
};

/* ============================ GEOMETRY QUERIES ============================ */
N.activeSmokes = function () { return smokes; };
N.activeFires = function () { return fires; };
/* debug/headless accessor — live projectile objects */
N.activeProjectiles = function () { return live; };

/* QA helper: spawn a fully grown smoke cloud at a world position (dev only,
   used by the game's ?smokeat= debug URL parameter to verify depth ordering) */
N.debugSmokeAt = function (pos) {
  if (!pos) return;
  var t = (CS.Game && CS.Game.time) || 0;
  var gy = groundUnder(pos);
  var y = (isFinite(gy) && gy > pos.y - 6) ? gy : pos.y;
  smokes.push({
    pos: { x: pos.x, y: y, z: pos.z },
    radius: SMOKE_RADIUS,
    maxRadius: SMOKE_RADIUS,
    born: t - 1,
    until: t + SMOKE_LIFE,
    nextHiss: t + 0.35,
    seed: 3.7
  });
};

N.sightBlocked = function (a, b) {
  if (!a || !b || !smokes.length) return false;
  var t = nowTime();
  for (var i = 0; i < smokes.length; i++) {
    var s = smokes[i];
    if (t >= s.until) continue;
    var r = s.radius < SMOKE_BLOCK_RADIUS ? s.radius : SMOKE_BLOCK_RADIUS;
    if (r < 0.35) continue;
    if (segSphere(a.x, a.y, a.z, b.x, b.y, b.z, s.pos.x, s.pos.y + 1.15, s.pos.z, r)) return true;
  }
  return false;
};

N.fireAt = function (pos) {
  if (!pos) return false;
  var t = nowTime();
  var r2 = FIRE_RADIUS * FIRE_RADIUS;
  for (var i = 0; i < fires.length; i++) {
    var f = fires[i];
    if (t >= f.until) continue;
    var dx = pos.x - f.pos.x, dz = pos.z - f.pos.z;
    if (dx * dx + dz * dz > r2) continue;
    if (Math.abs((pos.y || 0) - f.pos.y) > 3.0) continue;
    return true;
  }
  return false;
};

/* ============================ RENDER ============================ */
function BB(x, y, z, w, h, color, alpha, kind, add) {
  if (budget <= 0) return false;
  _bp.x = x; _bp.y = y; _bp.z = z;
  try { CS.Engine.drawBillboard(_bp, w, h, color, alpha, kind, add); } catch (e) { return false; }
  budget--;
  return true;
}

function drawProjectiles(t) {
  var E = CS.Engine;
  for (var i = 0; i < live.length; i++) {
    var p = live[i];
    if (p.dead) continue;
    _boxOpts.rotY = p.rot.y;
    _boxOpts.rotX = p.rot.x;
    _boxOpts.emissive = p.type === 'decoy' ? 1 : 0;
    _boxOpts.fog = true;
    try {
      E.drawBox(p.pos.x, p.pos.y, p.pos.z, 0.12, 0.12, 0.12, TYPE_COLORS[p.type], _boxOpts);
    } catch (e) { }
    BB(p.pos.x, p.pos.y, p.pos.z, 0.24, 0.24, TYPE_GLOW[p.type], 0.5, 3, true);
    if (hvlen(p.vel) > 2) {
      BB(p.pos.x - p.vel.x * 0.02, p.pos.y - p.vel.y * 0.02, p.pos.z - p.vel.z * 0.02,
        0.3, 0.3, TYPE_COLORS[p.type], 0.16, 3, true);
    }
    if (p.type === 'decoy' && p.active) {
      var blink = Math.sin(t * 14) > 0 ? 1 : 0.18;
      BB(p.pos.x, p.pos.y + 0.12, p.pos.z, 0.16, 0.16, 0xff3322, 0.6 * blink, 3, true);
    }
  }
}

function drawSmoke(s, t) {
  var age = t - s.born;
  var fade = 1;
  if (s.until - t < 2.5) fade = clampf((s.until - t) / 2.5, 0, 1);
  if (fade <= 0) return;
  var grow = sstep(clampf(age / 0.6, 0, 1));
  var gs = 0.55 + 0.45 * grow;
  var baseA = 0.78 * fade;
  var cx = s.pos.x, cy = s.pos.y, cz = s.pos.z;
  var i, a, rf, rr, yoff, sz, px, pz, py, al;
  for (i = 0; i < 18; i++) {
    a = i * 2.39996 + t * 0.17 + s.seed;
    rf = 0.32 + 0.64 * ((i * 0.373 + 0.11) % 1);
    rr = 2.15 * rf * gs;
    yoff = 0.35 + 1.5 * ((i * 0.617 + 0.23) % 1);
    sz = (2.15 + 0.9 * Math.sin(i * 2.1 + s.seed)) * gs;
    px = cx + Math.cos(a) * rr;
    pz = cz + Math.sin(a) * rr;
    py = cy + yoff * gs + 0.55 * Math.sin(t * 0.7 + i);
    al = baseA * (0.74 + 0.26 * Math.sin(i * 1.31 + t * 0.9));
    if (!BB(px, py, pz, sz, sz * 0.92, 0xb2b8c0, clampf(al, 0.05, 0.85), 1, false)) return;
  }
  for (i = 0; i < 4; i++) {
    a = i * 1.5708 + t * 0.12;
    rr = 1.95 * gs;
    px = cx + Math.cos(a) * rr;
    pz = cz + Math.sin(a) * rr;
    py = cy + 0.32;
    if (!BB(px, py, pz, 2.0 * gs, 1.1 * gs, 0x8f959c, 0.42 * fade, 1, false)) return;
  }
}

function drawFire(f, t) {
  var fadeIn = clampf((t - f.born) / 0.25, 0, 1);
  var fadeOut = clampf((f.until - t) / 0.8, 0, 1);
  var fade = fadeIn < fadeOut ? fadeIn : fadeOut;
  if (fade <= 0) return;
  var fy = f.pos.y;
  if (!BB(f.pos.x, fy + 0.18, f.pos.z, 3.4, 1.7, 0xff6a1a, 0.2 * fade, 3, true)) return;
  var i, ang, rr, hs, px, pz, col;
  for (i = 0; i < 10; i++) {
    ang = i * 0.6283 + t * 0.28 + Math.sin(t * 1.7 + i) * 0.18 + f.seed;
    rr = 2.45 * (0.28 + 0.72 * ((i * 0.531 + 0.07) % 1));
    hs = 0.42 + 0.58 * Math.abs(Math.sin(t * 6.3 + i * 1.9 + f.seed));
    px = f.pos.x + Math.cos(ang) * rr;
    pz = f.pos.z + Math.sin(ang) * rr;
    col = i % 3 === 0 ? 0xff4a12 : (i % 3 === 1 ? 0xff9a28 : 0xffc040);
    if (!BB(px, fy + 0.1 + hs * 0.45, pz, 0.72 + 0.55 * hs, 0.8 + 1.35 * hs,
      col, (0.5 + 0.38 * hs) * fade, 2, false)) return;
  }
  for (i = 0; i < 5; i++) {
    ang = i * 1.2566 + t * 0.5 + f.seed;
    rr = 1.15 * (0.3 + 0.7 * ((i * 0.7) % 1));
    hs = 0.5 + 0.5 * Math.abs(Math.sin(t * 8.1 + i * 2.3));
    px = f.pos.x + Math.cos(ang) * rr;
    pz = f.pos.z + Math.sin(ang) * rr;
    if (!BB(px, fy + 0.12 + hs * 0.35, pz, 0.55 + 0.4 * hs, 0.7 + 0.8 * hs,
      0xffe090, 0.45 * hs * fade, 2, false)) return;
  }
  for (i = 0; i < 4; i++) {
    var ph = (t * 0.85 + i * 0.31 + f.seed) % 1;
    if (!BB(f.pos.x + Math.sin(t * 2 + i * 2.1) * 1.7, fy + 0.25 + ph * 2.4,
      f.pos.z + Math.cos(t * 1.7 + i * 1.4) * 1.7, 0.12, 0.12, 0xffb050,
      (1 - ph) * 0.55 * fade, 3, true)) return;
  }
}

function drawEffects(t) {
  for (var i = 0; i < effects.length; i++) {
    var e = effects[i];
    var u = (t - e.born) / e.life;
    if (u < 0 || u > 1) continue;
    var size = e.size + e.grow * u;
    if (u < 0.25) size *= 0.6 + 1.6 * u;
    var alpha = e.alpha * (1 - u);
    if (alpha <= 0.01) continue;
    if (!BB(e.pos.x, e.pos.y, e.pos.z, size, size, e.color, alpha, e.kind, true)) return;
  }
}

N.draw = function () {
  try {
    var E = CS.Engine;
    if (!E || !E.drawBillboard) return;
    var t = nowTime();
    budget = MAX_BILLBOARDS;
    drawProjectiles(t);
    drawEffects(t);
    for (var i = 0; i < smokes.length; i++) drawSmoke(smokes[i], t);
    for (var j = 0; j < fires.length; j++) drawFire(fires[j], t);
  } catch (e) {
    if (typeof console !== 'undefined') console.error('Nades.draw', e);
  }
};

/* ============================ VIEWMODEL ============================ */
function vmBox(E, x, y, z, sx, sy, sz, color, rotY, rotX) {
  _vmOpts.rotY = rotY || 0;
  _vmOpts.rotX = rotX || 0;
  _vmOpts.fog = false;
  E.drawBox(x, y, z, sx, sy, sz, color, _vmOpts);
}

N.drawViewmodel = function () {
  try {
    var G = CS.Game;
    var E = CS.Engine;
    if (!G || !E || !E.drawBox) return;
    var a = G.player;
    if (!a || !a.selectedGrenade) return;
    var type = a.selectedGrenade;
    if (!TYPE_COLORS[type]) return;

    var s = N.throwAnim;
    var bob = Math.sin(nowTime() * 4.2) * 0.008;
    var tx = 0.34 - 0.05 * s;
    var ty = -0.30 + bob + 0.12 * s;
    var tz = -0.58 - 0.16 * s;

    /* sleeve */
    vmBox(E, 0.45, ty - 0.42, tz + 0.33, 0.18, 0.18, 0.30, 0x4f5a33, 0.15, 0.4);
    /* forearm */
    vmBox(E, 0.40, ty - 0.22, tz + 0.17, 0.12, 0.12, 0.30, 0xd7a06a, 0.12, 0.42);
    /* hand */
    vmBox(E, tx + 0.015, ty - 0.055, tz + 0.015, 0.12, 0.10, 0.11, 0xe0b080, 0.3, 0);
    /* grenade body */
    vmBox(E, tx, ty, tz, 0.135, 0.155, 0.135, TYPE_COLORS[type], 0.45, 0.1);
    /* top cap / fuse */
    vmBox(E, tx, ty + 0.092, tz, 0.055, 0.04, 0.055, 0x6a6a6a, 0, 0);
    /* pin ring while not thrown */
    if (s < 0.55) vmBox(E, tx + 0.085, ty + 0.055, tz, 0.028, 0.055, 0.028, 0xcfcfcf, 0, 0.5);
  } catch (e) {
    if (typeof console !== 'undefined') console.error('Nades.drawViewmodel', e);
  }
};

})(window.CS);
