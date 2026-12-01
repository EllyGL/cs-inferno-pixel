/* =========================================================================
   core.js  —  math, WebGL pixel renderer, collision, particles
   Owned by: LEAD.  Modules must NOT edit this file.
   Global namespace: window.CS
   ========================================================================= */
(function (global) {
'use strict';
var CS = global.CS = global.CS || {};

/* =========================== MATH =========================== */
function V(x, y, z) { return { x: x || 0, y: y || 0, z: z || 0 }; }
var vadd = CS.vadd = function (a, b) { return V(a.x + b.x, a.y + b.y, a.z + b.z); };
var vsub = CS.vsub = function (a, b) { return V(a.x - b.x, a.y - b.y, a.z - b.z); };
var vscale = CS.vscale = function (a, s) { return V(a.x * s, a.y * s, a.z * s); };
var vmul = CS.vmul = function (a, b) { return V(a.x * b.x, a.y * b.y, a.z * b.z); };
var vdot = CS.vdot = function (a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; };
var vcross = CS.vcross = function (a, b) {
  return V(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
};
var vlen = CS.vlen = function (a) { return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z); };
var vdist = CS.vdist = function (a, b) {
  var dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
};
var vdist2 = CS.vdist2 = function (a, b) {
  var dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
};
var vnorm = CS.vnorm = function (a) {
  var l = vlen(a);
  return l > 1e-9 ? V(a.x / l, a.y / l, a.z / l) : V(0, 0, 0);
};
var vclone = CS.vclone = function (a) { return V(a.x, a.y, a.z); };
var vlerp = CS.vlerp = function (a, b, t) {
  return V(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
};
var vwithY = CS.vwithY = function (a, y) { return V(a.x, y, a.z); };
CS.V = V;

var clamp = CS.clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };
var lerp = CS.lerp = function (a, b, t) { return a + (b - a) * t; };
var rand = CS.rand = function (a, b) {
  if (a === undefined) return Math.random();
  if (b === undefined) return Math.random() * a;
  return a + Math.random() * (b - a);
};
var randInt = CS.randInt = function (a, b) { return Math.floor(rand(a, b + 1)); };
CS.pick = function (arr) { return arr[Math.floor(Math.random() * arr.length)]; };
CS.DEG = Math.PI / 180;
CS.RAD = 180 / Math.PI;
CS.hypot2 = function (x, z) { return Math.sqrt(x * x + z * z); };
CS.angWrap = function (a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
CS.angDiff = function (a, b) { return CS.angWrap(a - b); };
CS.approach = function (cur, target, speed, dt) {
  var d = target - cur, m = speed * dt;
  return Math.abs(d) <= m ? target : cur + Math.sign(d) * m;
};
CS.moveToward = function (cur, target, maxDelta) {
  if (Math.abs(target - cur) <= maxDelta) return target;
  return cur + Math.sign(target - cur) * maxDelta;
};
CS.dirFromAngles = function (yaw, pitch) {
  var cp = Math.cos(pitch);
  return V(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp);
};
CS.anglesFromDir = function (d) {
  var h = CS.hypot2(d.x, d.z);
  return { yaw: Math.atan2(d.x, d.z), pitch: Math.atan2(d.y, h) };
};
CS.hexToRGB = function (hex) {
  if (typeof hex !== 'number') {
    if (Array.isArray(hex)) return hex;
    if (typeof hex === 'string' && hex[0] === '#') hex = parseInt(hex.slice(1), 16);
    else return [0.8, 0.8, 0.8];
  }
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
};
CS.rgbToCSS = function (c) {
  return 'rgb(' + Math.round(c[0] * 255) + ',' + Math.round(c[1] * 255) + ',' + Math.round(c[2] * 255) + ')';
};

/* =========================== MAT4 (column major) =========================== */
var M4 = CS.mat4 = {
  create: function () { return new Float32Array(16); },
  identity: function (m) {
    m[0] = 1; m[1] = 0; m[2] = 0; m[3] = 0;
    m[4] = 0; m[5] = 1; m[6] = 0; m[7] = 0;
    m[8] = 0; m[9] = 0; m[10] = 1; m[11] = 0;
    m[12] = 0; m[13] = 0; m[14] = 0; m[15] = 1;
    return m;
  },
  perspective: function (m, fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    m[0] = f / aspect; m[1] = 0; m[2] = 0; m[3] = 0;
    m[4] = 0; m[5] = f; m[6] = 0; m[7] = 0;
    m[8] = 0; m[9] = 0; m[10] = (far + near) * nf; m[11] = -1;
    m[12] = 0; m[13] = 0; m[14] = 2 * far * near * nf; m[15] = 0;
    return m;
  },
  /* view matrix from yaw/pitch/eye. forward = (sin yaw, sin pitch, cos yaw) */
  viewFromAngles: function (m, eye, yaw, pitch) {
    var cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    // forward
    var fx = sy * cp, fy = sp, fz = cy * cp;
    // right (horizontal)
    var rx = cy, ry = 0, rz = -sy;
    // up = f x r
    var ux = fy * rz - fz * ry, uy = fz * rx - fx * rz, uz = fx * ry - fy * rx;
    m[0] = rx; m[1] = ux; m[2] = -fx; m[3] = 0;
    m[4] = ry; m[5] = uy; m[6] = -fy; m[7] = 0;
    m[8] = rz; m[9] = uz; m[10] = -fz; m[11] = 0;
    m[12] = -(rx * eye.x + ry * eye.y + rz * eye.z);
    m[13] = -(ux * eye.x + uy * eye.y + uz * eye.z);
    m[14] = (fx * eye.x + fy * eye.y + fz * eye.z);
    m[15] = 1;
    return m;
  },
  boxModel: function (m, cx, cy, cz, sx, sy, sz, rotY, rotX) {
    var c = Math.cos(rotY || 0), s = Math.sin(rotY || 0);
    if (rotX) {
      var cxr = Math.cos(rotX), sxr = Math.sin(rotX);
      // Rx * Ry * S
      m[0] = c * sx; m[1] = 0; m[2] = -s * sx; m[3] = 0;
      m[4] = s * sxr * sy; m[5] = cxr * sy; m[6] = c * sxr * sy; m[7] = 0;
      m[8] = -s * cxr * sz; m[9] = -sxr * sz; m[10] = -c * cxr * sz; m[11] = 0;
    } else {
      m[0] = c * sx; m[1] = 0; m[2] = -s * sx; m[3] = 0;
      m[4] = 0; m[5] = sy; m[6] = 0; m[7] = 0;
      m[8] = s * sz; m[9] = 0; m[10] = c * sz; m[11] = 0;
    }
    m[12] = cx; m[13] = cy; m[14] = cz; m[15] = 1;
    return m;
  },
  mul: function (out, a, b) {
    var a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3],
      a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7],
      a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11],
      a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
    for (var i = 0; i < 4; i++) {
      var b0 = b[i * 4], b1 = b[i * 4 + 1], b2 = b[i * 4 + 2], b3 = b[i * 4 + 3];
      out[i * 4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
      out[i * 4 + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
      out[i * 4 + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
      out[i * 4 + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
    }
    return out;
  },
  transformPoint: function (m, p) {
    var x = p.x, y = p.y, z = p.z;
    var w = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (!w) w = 1;
    return {
      x: (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
      y: (m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
      z: (m[2] * x + m[6] * y + m[10] * z + m[14]) / w
    };
  }
};

/* =========================== COLLISION =========================== */
var Collide = CS.Collide = {
  solids: [],
  build: function (solids) {
    this.solids = [];
    for (var i = 0; i < solids.length; i++) {
      var s = solids[i];
      if (s.collide === false) continue;
      var hw = (s.w || 1) * 0.5, hh = (s.h || 1) * 0.5, hd = (s.d || 1) * 0.5;
      this.solids.push({
        min: { x: s.x - hw, y: s.y - hh, z: s.z - hd },
        max: { x: s.x + hw, y: s.y + hh, z: s.z + hd },
        solid: s, ref: s
      });
    }
    return this.solids.length;
  },
  raycast: function (o, d, maxDist, skip) {
    var best = null, bestT = maxDist === undefined ? 1000 : maxDist;
    var solids = this.solids;
    for (var i = 0; i < solids.length; i++) {
      var b = solids[i];
      if (skip && b.ref && skip(b.ref)) continue;
      var r = rayAABB(o, d, b, bestT);
      if (r) { bestT = r.t; best = { t: r.t, normal: r.normal, solid: b.ref, hit: true }; }
    }
    if (!best) return { hit: false, t: bestT, dist: bestT, point: vadd(o, vscale(d, bestT)), normal: V(0, 1, 0) };
    best.dist = best.t;
    best.point = vadd(o, vscale(d, best.t));
    return best;
  },
  /* returns true if segment a->b is free of world geometry */
  segmentClear: function (a, b, skip) {
    var dir = vsub(b, a), len = vlen(dir);
    if (len < 1e-4) return true;
    var r = this.raycast(a, vscale(dir, 1 / len), len - 0.02, skip);
    return !r.hit || r.dist >= len - 0.03;
  },
  /* highest solid top under (x,z) starting from y going down */
  groundY: function (x, z, fromY, maxDrop) {
    var best = -Infinity, solids = this.solids;
    for (var i = 0; i < solids.length; i++) {
      var b = solids[i];
      if (x < b.min.x || x > b.max.x || z < b.min.z || z > b.max.z) continue;
      if (b.max.y <= fromY + 0.01 && b.max.y > best) best = b.max.y;
    }
    return best;
  },
  overlapAny: function (min, max) {
    var solids = this.solids;
    for (var i = 0; i < solids.length; i++) {
      var b = solids[i];
      if (min.x < b.max.x && max.x > b.min.x &&
        min.y < b.max.y && max.y > b.min.y &&
        min.z < b.max.z && max.z > b.min.z) return b;
    }
    return null;
  },
  pointSolid: function (x, y, z) {
    return !!this.overlapAny({ x: x - 0.01, y: y - 0.01, z: z - 0.01 }, { x: x + 0.01, y: y + 0.01, z: z + 0.01 });
  },
  /* Move an actor whose pos.y is the FEET height. Returns {onGround}.
     Handles axis-separated collision + step-up. */
  moveActor: function (a, dx, dy, dz, stepH) {
    stepH = stepH === undefined ? 0.42 : stepH;
    var r = a.radius || 0.36, h = a.height || 1.75;
    var pos = a.pos, ground = false;
    var self = this;
    function blocked(px, py, pz) {
      return !!self.overlapAny(
        { x: px - r, y: py, z: pz - r },
        { x: px + r, y: py + h, z: pz + r }
      );
    }
    function hitAt(px, py, pz) { return self.overlapAny({ x: px - r, y: py, z: pz - r }, { x: px + r, y: py + h, z: pz + r }); }

    // --- Y axis ---
    if (dy !== 0) {
      var ny = pos.y + dy;
      var hitY = hitAt(pos.x, ny, pos.z);
      if (hitY) {
        if (dy < 0) { ny = hitY.max.y; ground = true; }
        else { ny = hitY.min.y - h; }
        a.vel.y = 0;
      }
      pos.y = ny;
    }

    // --- horizontal, with step-up, substepped ---
    var total = Math.hypot(dx, dz);
    var steps = Math.max(1, Math.ceil(total / 0.12));
    var sx = dx / steps, sz = dz / steps;
    for (var i = 0; i < steps; i++) {
      if (sx !== 0) {
        var nx = pos.x + sx;
        var hx = hitAt(nx, pos.y, pos.z);
        if (hx) {
          var liftedX = pos.y + stepH;
          if (!blocked(nx, liftedX, pos.z)) { pos.y = liftedX; pos.x = nx; }
          else pos.x = sx > 0 ? hx.min.x - r - 0.001 : hx.max.x + r + 0.001;
        } else pos.x = nx;
      }
      if (sz !== 0) {
        var nz = pos.z + sz;
        var hz = hitAt(pos.x, pos.y, nz);
        if (hz) {
          var liftedZ = pos.y + stepH;
          if (!blocked(pos.x, liftedZ, nz)) { pos.y = liftedZ; pos.z = nz; }
          else pos.z = sz > 0 ? hz.min.z - r - 0.001 : hz.max.z + r + 0.001;
        } else pos.z = nz;
      }
    }

    // --- ground probe (pos.y is feet) ---
    var gy = this.groundY(pos.x, pos.z, pos.y + 0.6);
    if (gy > -Infinity && pos.y <= gy + 0.08) { ground = true; pos.y = gy; }
    else if (gy > -Infinity && pos.y - gy < stepH * 0.5 && a.vel.y <= 0.01) { ground = true; pos.y = gy; }
    a.onGround = ground;
    return { onGround: ground };
  }
};

function rayAABB(o, d, b, maxT) {
  var tmin = 0, tmax = maxT, axis = -1;
  var m = b.min, M = b.max;
  // X
  if (Math.abs(d.x) < 1e-9) { if (o.x < m.x || o.x > M.x) return null; }
  else {
    var t1 = (m.x - o.x) / d.x, t2 = (M.x - o.x) / d.x;
    if (t1 > t2) { var tt = t1; t1 = t2; t2 = tt; }
    if (t1 > tmin) { tmin = t1; axis = 0; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  if (Math.abs(d.y) < 1e-9) { if (o.y < m.y || o.y > M.y) return null; }
  else {
    var t3 = (m.y - o.y) / d.y, t4 = (M.y - o.y) / d.y;
    if (t3 > t4) { var t5 = t3; t3 = t4; t4 = t5; }
    if (t3 > tmin) { tmin = t3; axis = 1; }
    if (t4 < tmax) tmax = t4;
    if (tmin > tmax) return null;
  }
  if (Math.abs(d.z) < 1e-9) { if (o.z < m.z || o.z > M.z) return null; }
  else {
    var t6 = (m.z - o.z) / d.z, t7 = (M.z - o.z) / d.z;
    if (t6 > t7) { var t8 = t6; t6 = t7; t7 = t8; }
    if (t6 > tmin) { tmin = t6; axis = 2; }
    if (t7 < tmax) tmax = t7;
    if (tmin > tmax) return null;
  }
  var n = V(0, 1, 0);
  if (axis === 0) n = V(d.x > 0 ? -1 : 1, 0, 0);
  else if (axis === 1) n = V(0, d.y > 0 ? -1 : 1, 0);
  else if (axis === 2) n = V(0, 0, d.z > 0 ? -1 : 1);
  return { t: tmin, normal: n };
}

/* =========================== PARTICLES =========================== */
var Particles = CS.Particles = {
  list: [],
  clear: function () { this.list.length = 0; },
  emit: function (opts) {
    var n = opts.count || 1;
    for (var i = 0; i < n; i++) {
      var spd = opts.speed || 2;
      var d = opts.dir ? vclone(opts.dir) : V(0, 1, 0);
      if (opts.spread) {
        d = vadd(d, V(rand(-opts.spread, opts.spread), rand(-opts.spread, opts.spread), rand(-opts.spread, opts.spread)));
      }
      d = vnorm(d);
      var s = spd * rand(0.4, 1.2);
      this.list.push({
        p: vclone(opts.pos),
        v: vscale(d, s),
        life: 0,
        max: opts.life || 0.6,
        size: (opts.size || 0.08) * rand(0.7, 1.3),
        grow: opts.grow || 0,
        color: opts.color || 0xffffff,
        kind: opts.kind || 0,
        drag: opts.drag === undefined ? 1.8 : opts.drag,
        grav: opts.gravity === undefined ? 4 : opts.gravity,
        fade: opts.fade || 1
      });
    }
  },
  update: function (dt) {
    var L = this.list;
    for (var i = L.length - 1; i >= 0; i--) {
      var p = L[i];
      p.life += dt;
      if (p.life >= p.max) { L.splice(i, 1); continue; }
      var dragF = Math.max(0, 1 - p.drag * dt);
      p.v.x *= dragF; p.v.z *= dragF; p.v.y = p.v.y * dragF - p.grav * dt;
      p.p.x += p.v.x * dt; p.p.y += p.v.y * dt; p.p.z += p.v.z * dt;
      if (p.p.y < 0.02) { p.p.y = 0.02; p.v.y = Math.abs(p.v.y) * 0.3; }
      p.size += p.grow * dt;
    }
  },
  draw: function (E) {
    var L = this.list;
    for (var i = 0; i < L.length; i++) {
      var p = L[i];
      var t = p.life / p.max;
      var alpha = (1 - t) * p.fade;
      E.drawBillboard(p.p, p.size, p.size, p.color, alpha, p.kind);
    }
  }
};

/* =========================== RENDERER =========================== */
var SHADERS = {
  worldVS: [
    'attribute vec3 aPos; attribute vec3 aNrm; attribute vec3 aCol;',
    'uniform mat4 uVP; uniform vec3 uEye; uniform vec3 uLightDir;',
    'varying vec3 vCol; varying float vFog;',
    'void main(){',
    '  gl_Position = uVP * vec4(aPos,1.0);',
    '  float lit = 0.64 + 0.52*max(dot(aNrm, uLightDir),0.0) + 0.07*max(0.0,-aNrm.y);',
    '  vCol = aCol*lit;',
    '  float dist = length(aPos-uEye);',
    '  vFog = clamp((dist-38.0)/95.0, 0.0, 0.82);',
    '}'
  ].join('\n'),
  worldFS: [
    'precision mediump float;',
    'varying vec3 vCol; varying float vFog; uniform vec3 uFogColor;',
    'void main(){',
    '  vec3 c = mix(vCol, uFogColor, vFog);',
    '  float l = dot(c, vec3(0.299,0.587,0.114));',
    '  c = mix(vec3(l), c, 1.14);',
    '  c = clamp(c*1.05, 0.0, 1.0);',
    '  gl_FragColor = vec4(c, 1.0);',
    '}'
  ].join('\n'),

  boxVS: [
    'attribute vec3 aPos; attribute vec3 aNrm;',
    'uniform mat4 uP; uniform mat4 uV; uniform mat4 uM;',
    'uniform vec3 uLightDir; uniform vec3 uColor; uniform vec3 uEye;',
    'uniform float uFogOn; uniform float uEmissive; uniform float uAlpha;',
    'varying vec3 vCol; varying float vFog; varying float vAlpha;',
    'void main(){',
    '  vec4 world = uM * vec4(aPos,1.0);',
    '  gl_Position = uP * uV * world;',
    '  vec3 n = normalize((uM * vec4(aNrm,0.0)).xyz);',
    '  float lit = uEmissive > 0.5 ? 1.12 : (0.64 + 0.5*max(dot(n,uLightDir),0.0) + 0.07*max(0.0,-n.y));',
    '  vCol = uColor*lit;',
    '  vAlpha = uAlpha;',
    '  float dist = length(world.xyz-uEye);',
    '  vFog = uFogOn > 0.5 ? clamp((dist-38.0)/95.0, 0.0, 0.82) : 0.0;',
    '}'
  ].join('\n'),
  boxFS: [
    'precision mediump float;',
    'varying vec3 vCol; varying float vFog; varying float vAlpha; uniform vec3 uFogColor;',
    'void main(){ gl_FragColor = vec4(mix(vCol, uFogColor, vFog), vAlpha); }'
  ].join('\n'),

  billVS: [
    'attribute vec2 aPos;',
    'uniform mat4 uVP; uniform vec3 uCenter; uniform vec3 uRight; uniform vec3 uUp;',
    'uniform vec2 uSize; uniform vec3 uColor; uniform float uAlpha; uniform float uKind;',
    'uniform vec3 uEye; uniform float uFogOn;',
    'varying vec2 vUV; varying vec3 vCol; varying float vA; varying float vFog;',
    'void main(){',
    '  vec3 wp = uCenter + uRight*(aPos.x*uSize.x) + uUp*(aPos.y*uSize.y);',
    '  gl_Position = uVP * vec4(wp,1.0);',
    '  vUV = aPos*0.5+0.5;',
    '  vCol = uColor; vA = uAlpha;',
    '  float dist = length(wp-uEye);',
    '  vFog = uFogOn > 0.5 ? clamp((dist-30.0)/110.0, 0.0, 0.6) : 0.0;',
    '}'
  ].join('\n'),
  billFS: [
    'precision mediump float;',
    'varying vec2 vUV; varying vec3 vCol; varying float vA; varying float vFog;',
    'uniform float uKind; uniform float uTime; uniform vec3 uFogColor;',
    'float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }',
    'void main(){',
    '  vec2 p = vUV*2.0-1.0;',
    '  float r = length(p);',
    '  float a;',
    '  if(uKind < 0.5){ a = smoothstep(1.0, 0.1, r); }',
    '  else if(uKind < 1.5){',
    '    float n = hash(floor(vUV*vec2(9.0+3.0*sin(uTime*0.5), 9.0)));',
    '    a = smoothstep(1.0, 0.25, r)*(0.72+0.4*n);',
    '  } else if(uKind < 2.5){',
    '    float n = hash(floor(vUV*vec2(8.0,8.0)+vec2(0.0,uTime*2.0)));',
    '    a = smoothstep(1.0, 0.0, r)*(0.6+0.55*n);',
    '  } else if(uKind < 3.5){ a = pow(max(0.0,1.0-r),1.6); }',
    '  else { a = smoothstep(1.0,0.0,r); }',
    '  vec3 c = mix(vCol, uFogColor, vFog);',
    '  gl_FragColor = vec4(c, a*vA);',
    '}'
  ].join('\n'),

  quadVS: [
    'attribute vec3 aPos; attribute vec2 aUV;',
    'uniform mat4 uVP; uniform vec3 uColor; uniform float uAlpha;',
    'varying vec2 vUV; varying vec3 vCol; varying float vA;',
    'void main(){ gl_Position = uVP*vec4(aPos,1.0); vUV=aUV; vCol=uColor; vA=uAlpha; }'
  ].join('\n'),
  quadFS: [
    'precision mediump float;',
    'varying vec2 vUV; varying vec3 vCol; varying float vA;',
    'uniform float uSoft;',
    'void main(){ float e = uSoft>0.5 ? smoothstep(0.0,0.35,min(vUV.y,1.0-vUV.y)) : 1.0;',
    '  gl_FragColor = vec4(vCol, vA*e); }'
  ].join('\n'),

  blitVS: [
    'attribute vec2 aPos; varying vec2 vUV;',
    'void main(){ vUV = aPos*0.5+0.5; gl_Position = vec4(aPos,0.0,1.0); }'
  ].join('\n'),
  blitFS: [
    'precision mediump float;',
    'varying vec2 vUV; uniform sampler2D uTex; uniform vec2 uLR; uniform float uScan;',
    'void main(){',
    '  vec3 c = texture2D(uTex, vUV).rgb;',
    '  c = floor(c*31.0+0.5)/31.0;',
    '  float line = mod(floor(vUV.y*uLR.y), 2.0);',
    '  c *= (line < 1.0 ? (1.0-uScan*0.05) : 1.0);',
    '  gl_FragColor = vec4(c, 1.0);',
    '}'
  ].join('\n'),

  tintVS: [
    'attribute vec2 aPos;',
    'void main(){ gl_Position = vec4(aPos,0.0,1.0); }'
  ].join('\n'),
  tintFS: [
    'precision mediump float; uniform vec4 uCol;',
    'void main(){ gl_FragColor = uCol; }'
  ].join('\n'),

  skyVS: [
    'attribute vec2 aPos; varying vec2 vUV;',
    'void main(){ vUV = aPos*0.5+0.5; gl_Position = vec4(aPos,0.0,1.0); }'
  ].join('\n'),
  skyFS: [
    'precision mediump float;',
    'varying vec2 vUV; uniform vec3 uTop; uniform vec3 uBot;',
    'void main(){',
    '  float t = clamp(vUV.y, 0.0, 1.0);',
    '  t = pow(t, 0.72);',
    '  gl_FragColor = vec4(mix(uBot, uTop, t), 1.0);',
    '}'
  ].join('\n')
};

var Engine = CS.Engine = {
  gl: null,
  canvas: null,
  pixelScale: 4,
  lrW: 320, lrH: 180,
  programs: {},
  worldVBO: null,
  worldCount: 0,
  cubeVBO: null,
  quadVBO: null,
  billVBO: null,
  fbo: null, fboTex: null, fboDepth: null,
  proj: M4.create(), view: M4.create(), vp: M4.create(), id: M4.create(),
  eye: V(0, 1.6, 0), yaw: 0, pitch: 0,
  fov: 90,
  near: 0.05, far: 260,
  fogColor: new Float32Array([0.10, 0.115, 0.15]),
  lightDir: vnorm(V(0.5, 0.82, 0.28)),
  time: 0,
  stats: { boxes: 0, bills: 0, draws: 0 },
  viewmodelMode: false,
  right: V(1, 0, 0), up: V(0, 1, 0), forward: V(0, 0, 1),
  _boxModel: M4.create(),
  _billList: [],

  init: function (canvas) {
    this.canvas = canvas;
    var force2d = false;
    try { force2d = /(?:^|[?&])render=2d(?:&|$)/.test((global.location && global.location.search) || ''); } catch (e) { }
    var gl = force2d ? null : this._createGL(canvas);
    if (!gl) {
      // No WebGL (GPU disabled / locked-down webview): transparently fall back to
      // the Canvas2D software rasterizer, which implements the same CS.Engine API.
      if (CS.Engine2D) {
        var E2 = CS.Engine2D;
        CS.Engine = E2;
        E2.force2d = force2d;
        E2.init(canvas);
        return E2;
      }
      throw new Error('WebGL unavailable');
    }
    this.gl = gl;
    this.isFallback = false;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.frontFace(gl.CCW);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0.05, 0.06, 0.08, 1);

    this.programs.world = this._prog(SHADERS.worldVS, SHADERS.worldFS);
    this.programs.box = this._prog(SHADERS.boxVS, SHADERS.boxFS);
    this.programs.bill = this._prog(SHADERS.billVS, SHADERS.billFS);
    this.programs.quad = this._prog(SHADERS.quadVS, SHADERS.quadFS);
    this.programs.blit = this._prog(SHADERS.blitVS, SHADERS.blitFS);
    this.programs.tint = this._prog(SHADERS.tintVS, SHADERS.tintFS);
    this.programs.sky = this._prog(SHADERS.skyVS, SHADERS.skyFS);
    M4.identity(this.id);
    this._createBuffers();
    this.resize();
    return this;
  },

  _createGL: function (canvas) {
    var types = ['webgl', 'experimental-webgl', 'webgl2'];
    var optsList = [
      { antialias: false, alpha: false, depth: true, powerPreference: 'high-performance' },
      { antialias: false, alpha: false, depth: true },
      { antialias: false, alpha: true, depth: true },
      {}
    ];
    for (var i = 0; i < types.length; i++) {
      for (var j = 0; j < optsList.length; j++) {
        try {
          var g = canvas.getContext(types[i], optsList[j]);
          if (g) return g;
        } catch (e) { }
      }
    }
    return null;
  },

  _prog: function (vs, fs) {
    var gl = this.gl;
    function compile(type, src) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error('shader: ' + gl.getShaderInfoLog(s) + '\n' + src);
      }
      return s;
    }
    var p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
    var o = { prog: p, u: {}, a: {} };
    var nu = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < nu; i++) {
      var info = gl.getActiveUniform(p, i);
      o.u[info.name] = gl.getUniformLocation(p, info.name);
    }
    var na = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES);
    for (var j = 0; j < na; j++) {
      var ai = gl.getActiveAttrib(p, j);
      o.a[ai.name] = gl.getAttribLocation(p, ai.name);
    }
    return o;
  },

  _createBuffers: function () {
    var gl = this.gl;
    // unit cube (36 verts, pos+nrm)
    var verts = [], faces = [
      // +Y
      { n: [0, 1, 0], v: [[-.5, .5, -.5], [-.5, .5, .5], [.5, .5, .5], [.5, .5, -.5]] },
      // -Y
      { n: [0, -1, 0], v: [[-.5, -.5, -.5], [.5, -.5, -.5], [.5, -.5, .5], [-.5, -.5, .5]] },
      // +X
      { n: [1, 0, 0], v: [[.5, -.5, -.5], [.5, .5, -.5], [.5, .5, .5], [.5, -.5, .5]] },
      // -X
      { n: [-1, 0, 0], v: [[-.5, -.5, -.5], [-.5, -.5, .5], [-.5, .5, .5], [-.5, .5, -.5]] },
      // +Z
      { n: [0, 0, 1], v: [[-.5, -.5, .5], [.5, -.5, .5], [.5, .5, .5], [-.5, .5, .5]] },
      // -Z
      { n: [0, 0, -1], v: [[-.5, -.5, -.5], [-.5, .5, -.5], [.5, .5, -.5], [.5, -.5, -.5]] }
    ];
    for (var f = 0; f < faces.length; f++) {
      var F = faces[f];
      var idx = [0, 1, 2, 0, 2, 3];
      for (var i = 0; i < 6; i++) {
        var v = F.v[idx[i]];
        verts.push(v[0], v[1], v[2], F.n[0], F.n[1], F.n[2]);
      }
    }
    this.cubeVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeVBO);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);

    // billboard quad
    this.billVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.billVBO);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    // dynamic quad (4 verts pos3+uv2), used for beams / tint / blit handled separately
    this.quadVBO = gl.createBuffer();
    this.dynQuad = gl.createBuffer();
    this.quadData = new Float32Array(4 * 5);

    // fullscreen quad
    this.fsQuadVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fsQuadVBO);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  },

  resize: function () {
    var c = this.canvas;
    var dpr = Math.min(global.devicePixelRatio || 1, 2);
    var cw = Math.max(320, Math.floor(c.clientWidth * dpr));
    var ch = Math.max(200, Math.floor(c.clientHeight * dpr));
    if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
    var ps = this.pixelScale;
    var lw = Math.max(160, Math.floor(cw / ps)), lh = Math.max(100, Math.floor(ch / ps));
    if (lw !== this.lrW || lh !== this.lrH || !this.fbo) {
      this.lrW = lw; this.lrH = lh;
      this._createFBO();
    }
    this.aspect = cw / ch;
  },
  setPixelScale: function (n) { this.pixelScale = n; this.fbo = null; this.resize(); },

  _createFBO: function () {
    var gl = this.gl;
    if (this.fbo) { gl.deleteFramebuffer(this.fbo); gl.deleteTexture(this.fboTex); gl.deleteRenderbuffer(this.fboDepth); }
    this.fboTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.fboTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.lrW, this.lrH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.fboDepth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.fboDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, this.lrW, this.lrH);
    this.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fboTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.fboDepth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  },

  /* Build static world geometry from map solids. Non-colliding decor included visually. */
  buildWorld: function (solids) {
    var gl = this.gl;
    var data = [];
    var light = this.lightDir;
    var faceShade = { 0: 1.0, 1: 0.46, 2: 0.76, 3: 0.66, 4: 0.9, 5: 0.72 };
    // face order matches cube: +Y, -Y, +X, -X, +Z, -Z
    var faceN = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
    for (var i = 0; i < solids.length; i++) {
      var s = solids[i];
      var w = s.w, h = s.h, d = s.d;
      var hw = w / 2, hh = h / 2, hd = d / 2;
      var rgb = CS.hexToRGB(s.color === undefined ? 0x8a8f99 : s.color);
      var jitter = s.jitter === false ? 1 : 0.93 + ((i * 37) % 13) / 90;
      var yaw = s.rotY || 0, cy = Math.cos(yaw), sy = Math.sin(yaw);
      for (var f = 0; f < 6; f++) {
        var n = faceN[f];
        // rotate normal
        var nx = n[0] * cy + n[2] * sy, ny = n[1], nz = -n[0] * sy + n[2] * cy;
        var naiveLit = 0.58 + 0.5 * Math.max(0, nx * light.x + ny * light.y + nz * light.z);
        var sh = faceShade[f] * (0.55 + 0.55 * naiveLit);
        var col = [rgb[0] * sh * jitter, rgb[1] * sh * jitter, rgb[2] * sh * jitter];
        var corners = cubeFaceCorners(f, hw, hh, hd);
        var idx = [0, 1, 2, 0, 2, 3];
        for (var k = 0; k < 6; k++) {
          var c = corners[idx[k]];
          var px = c[0] * cy + c[2] * sy, pz = -c[0] * sy + c[2] * cy;
          data.push(s.x + px, s.y + c[1], s.z + pz, nx, ny, nz, col[0], col[1], col[2]);
        }
      }
    }
    this.worldCount = data.length / 9;
    if (!this.worldVBO) this.worldVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.worldVBO);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  },

  setCamera: function (pos, yaw, pitch, fovDeg) {
    this.eye = pos; this.yaw = yaw; this.pitch = pitch;
    if (fovDeg) this.fov = fovDeg;
    // fov is HORIZONTAL (CS convention); convert to the vertical fov the projection needs
    var aspect = this.lrW / this.lrH;
    var fy = 2 * Math.atan(Math.tan(this.fov * CS.DEG * 0.5) / aspect);
    M4.perspective(this.proj, fy, aspect, this.near, this.far);
    M4.viewFromAngles(this.view, pos, yaw, pitch);
    M4.mul(this.vp, this.proj, this.view);
    var cp = Math.cos(pitch);
    this.forward = V(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp);
    this.right = V(Math.cos(yaw), 0, -Math.sin(yaw));
    this.up = vcross(this.forward, this.right);
  },

  beginFrame: function (skyColor) {
    var gl = this.gl;
    this.stats.boxes = 0; this.stats.bills = 0; this.stats.draws = 0;
    this._billList.length = 0;
    this._beamList = this._beamList || [];
    this._beamList.length = 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.lrW, this.lrH);
    gl.depthMask(true);
    gl.clearColor(0.05, 0.06, 0.08, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.viewmodelMode = false;
    // sky gradient (fullscreen, depth-free) — replaced the old giant-box skybox
    if (this._drawSky) this._drawSky();
  },

  /* derive a coherent sky gradient + fog from the map's single sky colour */
  setSkyColor: function (hex) {
    this.skyColor = hex;
    var c = CS.hexToRGB(hex);
    var lum = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    if (lum < 0.35) {
      // dusk / interior-friendly palette: deep blue zenith -> warm dust horizon
      this.skyTop = [0.15 + c[0] * 0.55, 0.20 + c[1] * 0.55, 0.34 + c[2] * 0.7];
      this.skyBot = [0.46, 0.36, 0.28];
    } else {
      this.skyTop = [0.34 + c[0] * 0.3, 0.52 + c[1] * 0.3, 0.78 + c[2] * 0.2];
      this.skyBot = [0.84, 0.78, 0.66];
    }
    this.fogColor = new Float32Array([this.skyBot[0] * 0.62, this.skyBot[1] * 0.62, this.skyBot[2] * 0.64]);
  },

  _drawSky: function () {
    var gl = this.gl, P = this.programs.sky;
    var top = this.skyTop || [0.24, 0.33, 0.46], bot = this.skyBot || [0.42, 0.38, 0.33];
    gl.useProgram(P.prog);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fsQuadVBO);
    gl.enableVertexAttribArray(P.a.aPos);
    gl.vertexAttribPointer(P.a.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.uniform3f(P.u.uTop, top[0], top[1], top[2]);
    gl.uniform3f(P.u.uBot, bot[0], bot[1], bot[2]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    this.stats.draws++;
  },

  drawWorld: function () {
    if (!this.worldCount) return;
    var gl = this.gl, P = this.programs.world;
    gl.useProgram(P.prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.worldVBO);
    var stride = 9 * 4;
    gl.enableVertexAttribArray(P.a.aPos); gl.vertexAttribPointer(P.a.aPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(P.a.aNrm); gl.vertexAttribPointer(P.a.aNrm, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(P.a.aCol); gl.vertexAttribPointer(P.a.aCol, 3, gl.FLOAT, false, stride, 24);
    gl.uniformMatrix4fv(P.u.uVP, false, this.vp);
    gl.uniform3f(P.u.uEye, this.eye.x, this.eye.y, this.eye.z);
    gl.uniform3f(P.u.uLightDir, this.lightDir.x, this.lightDir.y, this.lightDir.z);
    gl.uniform3fv(P.u.uFogColor, this.fogColor);
    gl.drawArrays(gl.TRIANGLES, 0, this.worldCount);
    this.stats.draws++;
  },

  /* opaque box. color = hex int. opts: {rotY, rotX, alpha, emissive, fog} */
  drawBox: function (x, y, z, sx, sy, sz, color, opts) {
    opts = opts || {};
    var gl = this.gl, P = this.programs.box;
    if (!P._ready) {
      gl.useProgram(P.prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeVBO);
      var st = 6 * 4;
      gl.enableVertexAttribArray(P.a.aPos); gl.vertexAttribPointer(P.a.aPos, 3, gl.FLOAT, false, st, 0);
      gl.enableVertexAttribArray(P.a.aNrm); gl.vertexAttribPointer(P.a.aNrm, 3, gl.FLOAT, false, st, 12);
      P._ready = true;
    } else gl.useProgram(P.prog);
    var m = M4.boxModel(this._boxModel, x, y, z, sx, sy, sz, opts.rotY || 0, opts.rotX || 0);
    gl.uniformMatrix4fv(P.u.uM, false, m);
    gl.uniformMatrix4fv(P.u.uP, false, this.proj);
    gl.uniformMatrix4fv(P.u.uV, false, this.viewmodelMode ? this.id : this.view);
    var c = CS.hexToRGB(color);
    gl.uniform3fv(P.u.uColor, c);
    gl.uniform3f(P.u.uLightDir, this.lightDir.x, this.lightDir.y, this.lightDir.z);
    gl.uniform3f(P.u.uEye, this.eye.x, this.eye.y, this.eye.z);
    gl.uniform3fv(P.u.uFogColor, this.fogColor);
    gl.uniform1f(P.u.uFogOn, this.viewmodelMode || opts.fog === false ? 0 : 1);
    gl.uniform1f(P.u.uEmissive, opts.emissive ? 1 : 0);
    var alpha = opts.alpha === undefined ? 1 : opts.alpha;
    gl.uniform1f(P.u.uAlpha, alpha);
    if (alpha < 1) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); }
    gl.drawArrays(gl.TRIANGLES, 0, 36);
    if (alpha < 1) gl.disable(gl.BLEND);
    this.stats.boxes++; this.stats.draws++;
  },

  /* billboard; kind: 0 soft, 1 smoke, 2 fire, 3 glow(additive), 4 hard circle */
  drawBillboard: function (pos, w, h, color, alpha, kind, additive) {
    this._billList.push({ pos: vclone(pos), w: w, h: h, color: color, alpha: alpha, kind: kind || 0, add: !!additive });
  },
  drawBeam: function (a, b, width, color, alpha) {
    this._beamList.push({ a: vclone(a), b: vclone(b), w: width, color: color, alpha: alpha });
  },

  _flushBillboards: function () {
    var gl = this.gl, L = this._billList;
    if (!L.length) return;
    var eye = this.eye;
    L.sort(function (p, q) { return vdist2(q.pos, eye) - vdist2(p.pos, eye); });
    var P = this.programs.bill;
    gl.useProgram(P.prog);
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.uniformMatrix4fv(P.u.uVP, false, this.vp);
    gl.uniform3f(P.u.uEye, eye.x, eye.y, eye.z);
    gl.uniform3fv(P.u.uFogColor, this.fogColor);
    gl.uniform1f(P.u.uTime, this.time);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.billVBO);
    gl.enableVertexAttribArray(P.a.aPos); gl.vertexAttribPointer(P.a.aPos, 2, gl.FLOAT, false, 0, 0);
    var lastAdd = null;
    for (var i = 0; i < L.length; i++) {
      var b = L[i];
      var add = b.add || b.kind === 3;
      if (lastAdd !== add) {
        lastAdd = add;
        gl.blendFunc(add ? gl.SRC_ALPHA : gl.SRC_ALPHA, add ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
      }
      gl.uniform3f(P.u.uCenter, b.pos.x, b.pos.y, b.pos.z);
      gl.uniform3f(P.u.uRight, this.right.x, this.right.y, this.right.z);
      gl.uniform3f(P.u.uUp, this.up.x, this.up.y, this.up.z);
      gl.uniform2f(P.u.uSize, b.w, b.h);
      gl.uniform3fv(P.u.uColor, CS.hexToRGB(b.color));
      gl.uniform1f(P.u.uAlpha, b.alpha);
      gl.uniform1f(P.u.uKind, b.kind);
      gl.uniform1f(P.u.uFogOn, 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.stats.bills++;
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.stats.draws += L.length;
    this._billList.length = 0;
  },

  _flushBeams: function () {
    var gl = this.gl, L = this._beamList;
    if (!L || !L.length) return;
    var P = this.programs.quad;
    gl.useProgram(P.prog);
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.uniformMatrix4fv(P.u.uVP, false, this.viewmodelMode ? this._vmVP || this.vp : this.vp);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynQuad);
    gl.enableVertexAttribArray(P.a.aPos); gl.vertexAttribPointer(P.a.aPos, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(P.a.aUV); gl.vertexAttribPointer(P.a.aUV, 2, gl.FLOAT, false, 20, 12);
    for (var i = 0; i < L.length; i++) {
      var bm = L[i];
      var dir = vsub(bm.b, bm.a), len = vlen(dir);
      if (len < 1e-4) continue;
      var mid = vscale(vadd(bm.a, bm.b), 0.5);
      // camera-facing width vector: perpendicular to dir and to (mid-eye)
      var toEye = vnorm(vsub(this.eye, mid));
      var side = vcross(dir, toEye);
      var sl = vlen(side);
      if (sl < 1e-5) continue;
      side = vscale(side, (bm.w / sl) * 0.5);
      var A1 = vsub(bm.a, side), A2 = vadd(bm.a, side);
      var B1 = vsub(bm.b, side), B2 = vadd(bm.b, side);
      var q = [A1.x, A1.y, A1.z, 0, 1, A2.x, A2.y, A2.z, 1, 1, B1.x, B1.y, B1.z, 0, 0, B2.x, B2.y, B2.z, 1, 0];
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(q), gl.DYNAMIC_DRAW);
      gl.uniform3fv(P.u.uColor, CS.hexToRGB(bm.color));
      gl.uniform1f(P.u.uAlpha, bm.alpha);
      gl.uniform1f(P.u.uSoft, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.stats.draws += L.length;
    this._beamList.length = 0;
  },

  /* draw viewmodel: use view-space coords. Call after beginViewmodel() */
  beginViewmodel: function (vmFov) {
    var gl = this.gl;
    this.viewmodelMode = true;
    gl.clear(gl.DEPTH_BUFFER_BIT);
    M4.perspective(this._vmProj = this._vmProj || M4.create(), (vmFov || 62) * CS.DEG, this.lrW / this.lrH, 0.01, 10);
    this._vmVP = M4.mul(this._vmVP || M4.create(), this._vmProj || M4.create(), this.id);
    this.programs.box._ready = false;
  },
  endViewmodel: function () { this.viewmodelMode = false; this.programs.box._ready = false; },

  /* Draw translucent world effects (smoke, fire, C4 beacon, particles, tracers)
     NOW, while the world depth buffer is still intact — otherwise they would be
     rendered after the viewmodel pass cleared depth and would show through walls. */
  flushTransparent: function () {
    this._flushBillboards();
    this._flushBeams();
  },

  endFrame: function (flash, tintColor) {
    this._flushBillboards();
    this._flushBeams();
    var gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.DEPTH_TEST);
    // blit
    var P = this.programs.blit;
    gl.useProgram(P.prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fsQuadVBO);
    gl.enableVertexAttribArray(P.a.aPos); gl.vertexAttribPointer(P.a.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fboTex);
    gl.uniform1i(P.u.uTex, 0);
    gl.uniform2f(P.u.uLR, this.lrW, this.lrH);
    gl.uniform1f(P.u.uScan, 0.35);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // flash / tint overlay
    var flashAmt = flash || 0;
    if (flashAmt > 0.002) {
      var T = this.programs.tint;
      gl.useProgram(T.prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fsQuadVBO);
      gl.enableVertexAttribArray(T.a.aPos); gl.vertexAttribPointer(T.a.aPos, 2, gl.FLOAT, false, 0, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      var c = tintColor || [1, 1, 1];
      gl.uniform4f(T.u.uCol, c[0], c[1], c[2], flashAmt);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disable(gl.BLEND);
    }
    gl.enable(gl.DEPTH_TEST);
  },

  /* project world point to canvas CSS pixels. returns {x,y,z(camera depth),visible} */
  project: function (p) {
    var m = this.vp;
    var x = p.x, y = p.y, z = p.z;
    var cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    var cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    var cz = m[2] * x + m[6] * y + m[10] * z + m[14];
    var cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 0.001) return { x: 0, y: 0, z: -1, visible: false };
    var ndcX = cx / cw, ndcY = cy / cw;
    return {
      x: (ndcX * 0.5 + 0.5) * this.canvas.clientWidth,
      y: (1 - (ndcY * 0.5 + 0.5)) * this.canvas.clientHeight,
      z: cw, visible: true
    };
  }
};

function cubeFaceCorners(f, hw, hh, hd) {
  switch (f) {
    case 0: return [[-hw, hh, -hd], [-hw, hh, hd], [hw, hh, hd], [hw, hh, -hd]];
    case 1: return [[-hw, -hh, -hd], [hw, -hh, -hd], [hw, -hh, hd], [-hw, -hh, hd]];
    case 2: return [[hw, -hh, -hd], [hw, hh, -hd], [hw, hh, hd], [hw, -hh, hd]];
    case 3: return [[-hw, -hh, -hd], [-hw, -hh, hd], [-hw, hh, hd], [-hw, hh, -hd]];
    case 4: return [[-hw, -hh, hd], [hw, -hh, hd], [hw, hh, hd], [-hw, hh, hd]];
    default: return [[-hw, -hh, -hd], [-hw, hh, -hd], [hw, hh, -hd], [hw, -hh, -hd]];
  }
}

/* =========================== DEBUG OVERLAY HOOKS =========================== */
CS.Perf = { frames: 0, fps: 0, _t: 0, update: function (dt) {
  this.frames++; this._t += dt;
  if (this._t >= 0.5) { this.fps = Math.round(this.frames / this._t); this.frames = 0; this._t = 0; }
} };

})(typeof window !== 'undefined' ? window : globalThis);
