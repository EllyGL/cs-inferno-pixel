/* =========================================================================
   render2d.js — Canvas2D software rasterizer fallback engine.
   Same public API as CS.Engine (core.js WebGL renderer) so the game also runs
   on machines/browsers without WebGL (GPU disabled webviews, remote desktops,
   --disable-3d-apis, ...).

   The canvas backing store IS the low-res pixel buffer (e.g. 320x180), stretched
   by CSS with image-rendering:pixelated.

   Opaque geometry is drawn with a per-BOX painter's algorithm, but with the
   important correctness rules this map needs:
     * box visibility is decided from its 8 projected CORNERS (never from the
       box centre), so huge floor slabs don't vanish when you walk past them;
     * faces are culled with their true FACE CENTRE, not a corner;
     * two paint layers: flat large slabs (floors/ceilings/roofs) first, then
       walls/props/actors — so ground can never cover the scene;
     * zero per-frame allocations in the hot path (fixed scratch buffers) to
       avoid GC stutter.
   ========================================================================= */
(function (CS) {
'use strict';
var M4 = CS.mat4;

var FACE_SHADE = [1.0, 0.46, 0.76, 0.66, 0.9, 0.72];
var FACE_N = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
// corner index = (x>0?4:0)|(y>0?2:0)|(z>0?1:0)
var FACE_IDX = [
  [2, 3, 7, 6],   // +Y
  [0, 1, 5, 4],   // -Y
  [4, 5, 7, 6],   // +X
  [0, 2, 3, 1],   // -X
  [1, 3, 7, 5],   // +Z
  [0, 4, 6, 2]    // -Z
];
var CORNER_SIGN = [
  [-1, -1, -1], [-1, -1, 1], [-1, 1, -1], [-1, 1, 1],
  [1, -1, -1], [1, -1, 1], [1, 1, -1], [1, 1, 1]
];

var NEAR_Z = -0.06, MAXV = 8;
var CAP_SLAB = 3000, CAP_MAIN = 6000, CAP_VM = 900;
var STRIDE = MAXV * 2;

function rgbStr(r, g, b) { return 'rgb(' + (r | 0) + ',' + (g | 0) + ',' + (b | 0) + ')'; }

function makeList(cap) {
  return {
    x: new Float32Array(cap * STRIDE),
    n: new Uint8Array(cap),
    d: new Float32Array(cap),
    c: new Uint32Array(cap),
    count: 0,
    cap: cap
  };
}
function resetList(L) { L.count = 0; }

var E = CS.Engine2D = {
  mode: '2d',
  isFallback: true,
  gl: null,
  canvas: null,
  ctx: null,
  pixelScale: 4,
  lrW: 320, lrH: 180, aspect: 1.777,
  eye: { x: 0, y: 1.6, z: 0 }, yaw: 0, pitch: 0, fov: 90,
  right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, forward: { x: 0, y: 0, z: 1 },
  proj: M4.create(), view: M4.create(), vp: M4.create(), id: M4.create(),
  skyColor: 0x1a1f2b, skyTop: [0.2, 0.26, 0.38], skyBot: [0.45, 0.36, 0.28],
  fogColor: [0.28, 0.22, 0.18],
  lightDir: CS.vnorm(CS.V(0.5, 0.82, 0.28)),
  stats: { boxes: 0, bills: 0, draws: 0 },
  viewmodelMode: false,
  _drawSky: null,

  /* ---------------------------------------------------------------- init */
  init: function (canvas) {
    var self = this;
    this.canvas = canvas;
    var ctx = null;
    try { ctx = canvas.getContext('2d', { alpha: false }); } catch (e) { }
    if (!ctx) {
      var nc = document.createElement('canvas');
      nc.id = canvas.id || 'view';
      nc.className = canvas.className || '';
      if (canvas.parentNode) canvas.parentNode.replaceChild(nc, canvas);
      this.canvas = canvas = nc;
      ctx = canvas.getContext('2d', { alpha: false });
    }
    if (!ctx) throw new Error('Canvas2D unavailable');
    this.ctx = ctx;
    ctx.imageSmoothingEnabled = false;
    M4.identity(this.id);

    this.slabList = makeList(CAP_SLAB);
    this.mainList = makeList(CAP_MAIN);
    this.vmList = makeList(CAP_VM);

    this._bills = [];
    this._beams = [];
    this._order = [];
    this._orderVM = [];
    this._colCache = Object.create(null);
    this._colCacheN = 0;

    // fixed scratch (no per-frame allocation)
    this._scrW = new Float32Array(8 * 3);    // world / camera-space corners
    this._scrV = new Float32Array(8 * 3);    // view-space corners
    this._scrSX = new Float32Array(8);
    this._scrSY = new Float32Array(8);
    this._clipP = new Float32Array(MAXV * 3);
    this._clipX = new Float32Array(MAXV);
    this._clipY = new Float32Array(MAXV);
    this._scrN = new Float32Array(18);
    this._scrC = new Uint32Array(6);
    this._scrFC = new Float32Array(18);      // face centres (world/camera space)
    this._vmProjCache = null;
    this._quality = 0.5;                     // internal resolution = window * quality
    this._autoScale = 1;                     // adaptive extra downscale (>= 1)
    this._ftAvg = 16;                        // smoothed render time (ms)
    this._frameN = 0;

    this.resize();
    this._drawSky = function () { self._skyFill(); };
    return this;
  },

  resize: function () {
    var c = this.canvas;
    var cw = Math.max(320, c.clientWidth || 1280);
    var ch = Math.max(200, c.clientHeight || 720);
    // internal resolution: a fraction of the window (sharp enough to see distant
    // players) with an adaptive multiplier for slow software rasterization.
    var q = this._quality || 0.5;
    var ih = Math.round(ch * q / Math.max(1, this._autoScale || 1));
    ih = Math.max(220, Math.min(820, ih));
    var iw = Math.round(ih * (cw / ch));
    var maxPix = 1000 * 580;
    if (iw * ih > maxPix) {
      var k = Math.sqrt(maxPix / (iw * ih));
      iw = Math.max(280, Math.round(iw * k));
      ih = Math.max(160, Math.round(ih * k));
    }
    this.lrW = iw; this.lrH = ih;
    if (c.width !== iw) c.width = iw;
    if (c.height !== ih) c.height = ih;
    this.aspect = iw / ih;
    this._focal = (ih * 0.5) / Math.tan(this._fovY() * 0.5);
    this._skyGrad = null;
  },

  /* quality preset: the game's pixel-scale setting maps to internal resolution.
     2 = sharpest (0.8x window) ... 6 = chunkiest (0.33x) */
  setPixelScale: function (n) {
    var map = { 2: 0.8, 3: 0.65, 4: 0.5, 5: 0.4, 6: 0.33 };
    this.pixelScale = n;
    this._quality = map[n] || 0.5;
    this._autoScale = 1;
    this.resize();
  },

  _fovY: function () {
    var fovH = (this.fov || 90) * CS.DEG;
    return 2 * Math.atan(Math.tan(fovH * 0.5) / (this.aspect || 1.777));
  },

  setSkyColor: function (hex) {
    this.skyColor = hex;
    var c = CS.hexToRGB(hex);
    var lum = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    if (lum < 0.35) {
      this.skyTop = [0.15 + c[0] * 0.55, 0.20 + c[1] * 0.55, 0.34 + c[2] * 0.7];
      this.skyBot = [0.46, 0.36, 0.28];
    } else {
      this.skyTop = [0.34 + c[0] * 0.3, 0.52 + c[1] * 0.3, 0.78 + c[2] * 0.2];
      this.skyBot = [0.84, 0.78, 0.66];
    }
    this.fogColor = [this.skyBot[0] * 0.62, this.skyBot[1] * 0.62, this.skyBot[2] * 0.64];
    this._skyGrad = null;
    var self = this;
    this._drawSky = function () { self._skyFill(); };
  },

  /* --------------------------------------------------------- world boxes */
  buildWorld: function (solids) {
    var L = this.lightDir;
    // Pre-split long boxes into ~4m chunks: painter's algorithm sorts whole boxes,
    // so big slabs/walls would otherwise swallow or bleed through smaller geometry.
    var chunks = [];
    var i, s, ix, iy, iz;
    for (i = 0; i < solids.length; i++) {
      s = solids[i];
      var rotY = s.rotY || 0;
      if (rotY !== 0) { chunks.push({ x: s.x, y: s.y, z: s.z, w: s.w, h: s.h, d: s.d, c: s.color, j: s.jitter, r: rotY }); continue; }
      var nx = s.w > 5.2 ? Math.ceil(s.w / 4) : 1;
      var ny = s.h > 5.2 ? Math.ceil(s.h / 4) : 1;
      var nz = s.d > 5.2 ? Math.ceil(s.d / 4) : 1;
      if (nx * ny * nz === 1) { chunks.push({ x: s.x, y: s.y, z: s.z, w: s.w, h: s.h, d: s.d, c: s.color, j: s.jitter, r: 0 }); continue; }
      var cw = s.w / nx, chh = s.h / ny, cd = s.d / nz;
      for (ix = 0; ix < nx; ix++) for (iy = 0; iy < ny; iy++) for (iz = 0; iz < nz; iz++) {
        chunks.push({
          x: s.x + (ix + 0.5 - nx * 0.5) * cw,
          y: s.y + (iy + 0.5 - ny * 0.5) * chh,
          z: s.z + (iz + 0.5 - nz * 0.5) * cd,
          w: cw, h: chh, d: cd, c: s.color, j: s.jitter, r: 0
        });
      }
    }
    var nB = chunks.length;
    this.wCorner = new Float32Array(nB * 24);
    this.wNormal = new Float32Array(nB * 18);
    this.wFaceC = new Float32Array(nB * 18);
    this.wColor = new Uint32Array(nB * 6);
    this.wCenter = new Float32Array(nB * 3);
    this.wN = nB;
    this.wSlab = new Uint8Array(nB);
    var slabIdx = [], solidIdx = [];
    for (i = 0; i < nB; i++) {
      s = chunks[i];
      var hw = s.w / 2, hh = s.h / 2, hd = s.d / 2;
      var base = CS.hexToRGB(s.c === undefined ? 0x8a8f99 : s.c);
      var jitter = s.j === false ? 1 : 0.93 + ((i * 37) % 13) / 90;
      var yaw = s.r || 0, cy = Math.cos(yaw), sy = Math.sin(yaw);
      for (var k = 0; k < 8; k++) {
        var lx = CORNER_SIGN[k][0] * hw, ly = CORNER_SIGN[k][1] * hh, lz = CORNER_SIGN[k][2] * hd;
        var o = i * 24 + k * 3;
        this.wCorner[o] = s.x + lx * cy + lz * sy;
        this.wCorner[o + 1] = s.y + ly;
        this.wCorner[o + 2] = s.z + (-lx * sy + lz * cy);
      }
      this.wCenter[i * 3] = s.x; this.wCenter[i * 3 + 1] = s.y; this.wCenter[i * 3 + 2] = s.z;
      for (var f = 0; f < 6; f++) {
        var nn = FACE_N[f];
        var lit = Math.max(0, nn[0] * L.x + nn[1] * L.y + nn[2] * L.z);
        var naive = 0.58 + 0.5 * lit;
        var mul = FACE_SHADE[f] * (0.55 + 0.55 * naive) * (0.64 + 0.52 * lit + 0.07 * Math.max(0, -nn[1])) * jitter;
        var no = i * 18 + f * 3;
        this.wNormal[no] = nn[0] * cy + nn[2] * sy;
        this.wNormal[no + 1] = nn[1];
        this.wNormal[no + 2] = -nn[0] * sy + nn[2] * cy;
        var id = FACE_IDX[f], fcx = 0, fcy = 0, fcz = 0;
        for (var q = 0; q < 4; q++) {
          var co2 = i * 24 + id[q] * 3;
          fcx += this.wCorner[co2]; fcy += this.wCorner[co2 + 1]; fcz += this.wCorner[co2 + 2];
        }
        this.wFaceC[no] = fcx * 0.25; this.wFaceC[no + 1] = fcy * 0.25; this.wFaceC[no + 2] = fcz * 0.25;
        this.wColor[i * 6 + f] =
          ((Math.min(255, base[0] * 255 * mul) | 0) << 16) |
          ((Math.min(255, base[1] * 255 * mul) | 0) << 8) |
          (Math.min(255, base[2] * 255 * mul) | 0);
      }
      if (s.h <= 1.7 && (s.w * s.d) >= 30) { this.wSlab[i] = 1; slabIdx.push(i); }
      else solidIdx.push(i);
    }
    this.slabIdx = Int32Array.from(slabIdx);
    this.solidIdx = Int32Array.from(solidIdx);
    return nB;
  },

  /* ------------------------------------------------------------ camera */
  setCamera: function (pos, yaw, pitch, fovDeg) {
    this.eye = pos; this.yaw = yaw; this.pitch = pitch;
    if (fovDeg) this.fov = fovDeg;
    var aspect = this.aspect || 1.777;
    var fy = this._fovY();
    this._focal = (this.lrH * 0.5) / Math.tan(fy * 0.5);
    M4.perspective(this.proj, fy, aspect, 0.05, 260);
    M4.viewFromAngles(this.view, pos, yaw, pitch);
    M4.mul(this.vp, this.proj, this.view);
    var cp = Math.cos(pitch);
    this.forward = { x: Math.sin(yaw) * cp, y: Math.sin(pitch), z: Math.cos(yaw) * cp };
    this.right = { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) };
    this.up = CS.vcross(this.forward, this.right);
  },

  /* --------------------------------------------------------- frame mgmt */
  beginFrame: function () {
    this.stats.boxes = 0; this.stats.bills = 0; this.stats.draws = 0;
    this._t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    resetList(this.slabList); resetList(this.mainList); resetList(this.vmList);
    this._bills.length = 0; this._beams.length = 0;
    this.viewmodelMode = false;
    if (this._drawSky) this._drawSky();
    else {
      this.ctx.fillStyle = rgbStr(this.skyBot[0] * 255, this.skyBot[1] * 255, this.skyBot[2] * 255);
      this.ctx.fillRect(0, 0, this.lrW, this.lrH);
    }
  },

  _skyFill: function () {
    var ctx = this.ctx, W = this.lrW, H = this.lrH;
    if (!this._skyGrad) {
      var g = ctx.createLinearGradient(0, 0, 0, H);
      var t = this.skyTop, b = this.skyBot;
      g.addColorStop(0, rgbStr(t[0] * 255, t[1] * 255, t[2] * 255));
      g.addColorStop(1, rgbStr(b[0] * 255, b[1] * 255, b[2] * 255));
      this._skyGrad = g;
    }
    ctx.fillStyle = this._skyGrad;
    ctx.fillRect(0, 0, W, H);
  },

  /* ------------------------------------------------------------- opaque */
  drawWorld: function () {
    var slab = this.slabIdx, solid = this.solidIdx, i, idx;
    if (!slab && !solid) return;
    if (slab) for (i = 0; i < slab.length; i++) { idx = slab[i]; if (this._drawBoxIdx(idx, 0)) { } }
    for (i = 0; i < solid.length; i++) { idx = solid[i]; this._drawBoxIdx(idx, 1); }
    this.stats.draws++;
  },

  /* returns true if the box contributed anything */
  _drawBoxIdx: function (idx, layer) {
    var m = this.view, eye = this.eye;
    var co = idx * 24;
    var vs = this._scrV, W = this.lrW, H = this.lrH;
    // screen.x = W/2 + focal * vx/(-vz) ; screen.y = H/2 - focal * vy/(-vz)
    // (focal already contains the aspect ratio: focal = (H/2)/tan(fovY/2))
    var fx = this._focal, fy = this._focal;
    var cx0 = W * 0.5, cy0 = H * 0.5;
    var anyFront = false, minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (var k = 0; k < 8; k++) {
      var ox = this.wCorner[co + k * 3] - eye.x;
      var oy = this.wCorner[co + k * 3 + 1] - eye.y;
      var oz = this.wCorner[co + k * 3 + 2] - eye.z;
      var vx = m[0] * ox + m[4] * oy + m[8] * oz;
      var vy = m[1] * ox + m[5] * oy + m[9] * oz;
      var vz = m[2] * ox + m[6] * oy + m[10] * oz;
      vs[k * 3] = vx; vs[k * 3 + 1] = vy; vs[k * 3 + 2] = vz;
      if (vz <= NEAR_Z) {
        anyFront = true;
        var w = -vz;
        var sx = cx0 + vx * fx / w, sy = cy0 - vy * fy / w;
        if (sx < minX) minX = sx; if (sx > maxX) maxX = sx;
        if (sy < minY) minY = sy; if (sy > maxY) maxY = sy;
      }
    }
    if (!anyFront) return false;                                   // wholly behind the camera
    if (maxX < -8 || minX > W + 8 || maxY < -8 || minY > H + 8) return false;  // off-screen

    var c = idx * 3;
    var dx = this.wCenter[c] - eye.x, dy = this.wCenter[c + 1] - eye.y, dz = this.wCenter[c + 2] - eye.z;
    var depth = -(m[2] * dx + m[6] * dy + m[10] * dz);   // centre depth drives painter order
    var L = layer === 0 ? this.slabList : this.mainList;
    for (var f = 0; f < 6; f++) {
      var no = idx * 18 + f * 3;
      var nx = this.wNormal[no], ny = this.wNormal[no + 1], nz = this.wNormal[no + 2];
      var fcx = this.wFaceC[no] - eye.x, fcy = this.wFaceC[no + 1] - eye.y, fcz = this.wFaceC[no + 2] - eye.z;
      if (nx * fcx + ny * fcy + nz * fcz > 0.01) continue;   // face points away from the camera
      this._emitFace(vs, FACE_IDX[f], this.wColor[idx * 6 + f], depth, L, cx0, cy0, fx, fy);
    }
    return true;
  },

  /* emit one box face (4 view-space corners) into a paint list */
  _emitFace: function (vs, idx, col, depth, L, cx0, cy0, fx, fy) {
    var i0 = idx[0], i1 = idx[1], i2 = idx[2], i3 = idx[3];
    var z0 = vs[i0 * 3 + 2], z1 = vs[i1 * 3 + 2], z2 = vs[i2 * 3 + 2], z3 = vs[i3 * 3 + 2];
    var n, px = this._clipX, py = this._clipY;
    if (z0 <= NEAR_Z && z1 <= NEAR_Z && z2 <= NEAR_Z && z3 <= NEAR_Z) {
      px[0] = vs[i0 * 3]; py[0] = vs[i0 * 3 + 1];
      px[1] = vs[i1 * 3]; py[1] = vs[i1 * 3 + 1];
      px[2] = vs[i2 * 3]; py[2] = vs[i2 * 3 + 1];
      px[3] = vs[i3 * 3]; py[3] = vs[i3 * 3 + 1];
      // project 4
      var j;
      for (j = 0; j < 4; j++) {
        var w = -vs[idx[j] * 3 + 2];
        px[j] = cx0 + vs[idx[j] * 3] * fx / w;
        py[j] = cy0 - vs[idx[j] * 3 + 1] * fy / w;
      }
      n = 4;
    } else {
      // clip the quad against the near plane (Sutherland-Hodgman), allocation-free
      var cw = this._clipP, m2 = 0;
      for (var e = 0; e < 4; e++) {
        var r = (e + 1) % 4;
        var eo = idx[e] * 3, ro = idx[r] * 3;
        var ez = vs[eo + 2], rz = vs[ro + 2];
        var inA = ez <= NEAR_Z, inB = rz <= NEAR_Z;
        if (inA) { cw[m2 * 3] = vs[eo]; cw[m2 * 3 + 1] = vs[eo + 1]; cw[m2 * 3 + 2] = ez; m2++; }
        if (inA !== inB) {
          var tt = (NEAR_Z - ez) / (rz - ez);
          cw[m2 * 3] = vs[eo] + (vs[ro] - vs[eo]) * tt;
          cw[m2 * 3 + 1] = vs[eo + 1] + (vs[ro + 1] - vs[eo + 1]) * tt;
          cw[m2 * 3 + 2] = NEAR_Z;
          m2++;
        }
        if (m2 >= MAXV) break;
      }
      if (m2 < 3) return;
      for (var q = 0; q < m2; q++) {
        var wq = -cw[q * 3 + 2];
        if (wq < 0.02) return;
        px[q] = cx0 + cw[q * 3] * fx / wq;
        py[q] = cy0 - cw[q * 3 + 1] * fy / wq;
      }
      n = m2;
    }
    // expand slightly around the centroid so canvas AA leaves no hairline cracks
    var mx = 0, my = 0, s;
    for (s = 0; s < n; s++) { mx += px[s]; my += py[s]; }
    mx /= n; my /= n;
    // drop sub-pixel polygons (huge win for distant geometry)
    var area2 = 0;
    for (s = 0; s < n; s++) {
      var s2 = (s + 1) % n;
      area2 += px[s] * py[s2] - px[s2] * py[s];
    }
    if (Math.abs(area2) < 2.4) return;
    var EX = 0.45;
    for (s = 0; s < n; s++) {
      var ddx = px[s] - mx, ddy = py[s] - my, l = Math.sqrt(ddx * ddx + ddy * ddy);
      if (l > 0.01) { px[s] = mx + ddx * (1 + EX / l); py[s] = my + ddy * (1 + EX / l); }
    }
    // store
    var li = L.count;
    if (li >= L.cap) return;
    var o = li * STRIDE;
    for (s = 0; s < n; s++) { L.x[o + s * 2] = px[s]; L.x[o + s * 2 + 1] = py[s]; }
    L.n[li] = n; L.d[li] = depth; L.c[li] = col;
    L.count = li + 1;
    this.stats.boxes++;
  },

  /* --------------------------------------------------------- dynamic box */
  drawBox: function (x, y, z, sx, sy, sz, color, opts) {
    opts = opts || {};
    var vm = this.viewmodelMode;
    var base = CS.hexToRGB(color), Lg = this.lightDir;
    var rotY = opts.rotY || 0, rotX = opts.rotX || 0;
    var cy = Math.cos(rotY), sy2 = Math.sin(rotY);
    var cxr = Math.cos(rotX), sxr = Math.sin(rotX);
    var alpha = opts.alpha === undefined ? 1 : opts.alpha;
    if (alpha < 0.85) return;
    var eye = this.eye, m = this.view;
    var wx = this._scrW, vs = this._scrV, nrm = this._scrN, cols = this._scrC, fc = this._scrFC;
    var minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, anyFront = false;
    var fx = (vm ? this._focalVM : this._focal), fy = (vm ? this._focalVM : this._focal);
    var cx0 = this.lrW * 0.5, cy0 = this.lrH * 0.5;
    for (var k = 0; k < 8; k++) {
      var lx = CORNER_SIGN[k][0] * sx * 0.5, ly = CORNER_SIGN[k][1] * sy * 0.5, lz = CORNER_SIGN[k][2] * sz * 0.5;
      var ry = ly * cxr - lz * sxr, rz = ly * sxr + lz * cxr;
      var wxp = lx * cy + rz * sy2, wyp = ry, wzp = -lx * sy2 + rz * cy;
      var X = x + wxp, Y = y + wyp, Z = z + wzp;
      wx[k * 3] = X; wx[k * 3 + 1] = Y; wx[k * 3 + 2] = Z;
      var vx2, vy2, vz2;
      if (vm) { vx2 = X; vy2 = Y; vz2 = Z; }
      else {
        var ox = X - eye.x, oy = Y - eye.y, oz = Z - eye.z;
        vx2 = m[0] * ox + m[4] * oy + m[8] * oz;
        vy2 = m[1] * ox + m[5] * oy + m[9] * oz;
        vz2 = m[2] * ox + m[6] * oy + m[10] * oz;
      }
      vs[k * 3] = vx2; vs[k * 3 + 1] = vy2; vs[k * 3 + 2] = vz2;
      if (vz2 <= NEAR_Z) {
        anyFront = true;
        var w = -vz2;
        var px2 = cx0 + vx2 * fx / w, py2 = cy0 - vy2 * fy / w;
        if (px2 < minX) minX = px2; if (px2 > maxX) maxX = px2;
        if (py2 < minY) minY = py2; if (py2 > maxY) maxY = py2;
      }
    }
    if (!anyFront) return;
    if (maxX < -8 || minX > this.lrW + 8 || maxY < -8 || minY > this.lrH + 8) return;

    for (var f = 0; f < 6; f++) {
      var nn = FACE_N[f];
      var nx0 = nn[0] * cy + nn[2] * sy2, ny0 = nn[1], nz0 = -nn[0] * sy2 + nn[2] * cy;
      var nX = nx0, nY = ny0 * cxr - nz0 * sxr, nZ = ny0 * sxr + nz0 * cxr;
      nrm[f * 3] = nX; nrm[f * 3 + 1] = nY; nrm[f * 3 + 2] = nZ;
      var lit = Math.max(0, nX * Lg.x + nY * Lg.y + nZ * Lg.z);
      var mul = opts.emissive ? 1.12 : (0.64 + 0.5 * lit + 0.07 * Math.max(0, -nY));
      cols[f] = ((Math.min(255, base[0] * 255 * mul) | 0) << 16) |
        ((Math.min(255, base[1] * 255 * mul) | 0) << 8) |
        (Math.min(255, base[2] * 255 * mul) | 0);
      // face centre from the world corners
      var id = FACE_IDX[f];
      fc[f * 3] = (wx[id[0] * 3] + wx[id[1] * 3] + wx[id[2] * 3] + wx[id[3] * 3]) * 0.25;
      fc[f * 3 + 1] = (wx[id[0] * 3 + 1] + wx[id[1] * 3 + 1] + wx[id[2] * 3 + 1] + wx[id[3] * 3 + 1]) * 0.25;
      fc[f * 3 + 2] = (wx[id[0] * 3 + 2] + wx[id[1] * 3 + 2] + wx[id[2] * 3 + 2] + wx[id[3] * 3 + 2]) * 0.25;
    }
    var depth;
    if (vm) {
      var zsum = 0;
      for (var vk = 0; vk < 8; vk++) zsum += vs[vk * 3 + 2];
      depth = -(zsum / 8);
    } else {
      var dx = x - eye.x, dy = y - eye.y, dz = z - eye.z;
      depth = -(m[2] * dx + m[6] * dy + m[10] * dz);
    }
    var Lst = vm ? this.vmList : this.mainList;
    for (var f2 = 0; f2 < 6; f2++) {
      var nx = nrm[f2 * 3], ny = nrm[f2 * 3 + 1], nz = nrm[f2 * 3 + 2];
      var fcx = fc[f2 * 3], fcy = fc[f2 * 3 + 1], fcz = fc[f2 * 3 + 2];
      if (vm) {
        if (nx * fcx + ny * fcy + nz * fcz > 0.01) continue;
      } else {
        var ex = fcx - eye.x, ey = fcy - eye.y, ez = fcz - eye.z;
        if (nx * ex + ny * ey + nz * ez > 0.01) continue;
      }
      this._emitFace(vs, FACE_IDX[f2], cols[f2], depth, Lst, cx0, cy0, fx, fy);
    }
  },

  /* ------------------------------------------------------------ effects */
  drawBillboard: function (pos, w, h, color, alpha, kind, additive) {
    this._bills.push({ x: pos.x, y: pos.y, z: pos.z, w: w, h: h, c: color, a: alpha, k: kind || 0, add: !!additive });
    this.stats.bills++;
  },
  drawBeam: function (a, b, width, color, alpha) {
    this._beams.push({ ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, w: width, c: color, al: alpha });
  },

  beginViewmodel: function (fovDeg) {
    this.viewmodelMode = true;
    var fy = (fovDeg || 62) * CS.DEG;
    this._focalVM = (this.lrH * 0.5) / Math.tan(fy * 0.5);
    resetList(this.vmList);
  },
  endViewmodel: function () { this.viewmodelMode = false; },

  /* 2D has no depth buffer: billboards are merged into the opaque painters queue
     in endFrame(), so this is a no-op (kept for API parity with the WebGL engine) */
  flushTransparent: function () { },

  endFrame: function (flash, tintColor) {
    var ctx = this.ctx;
    // 1) big flat slabs (floors / ceilings / roofs) form the base layer
    this._fillList(this.slabList, true);
    // 2) everything else, depth-interleaved with billboards so smoke / C4 beacon /
    //    particles are correctly occluded by walls and walls can hide behind smoke
    var bills = this._sortBills();
    this._fillMerged(this.mainList, bills);
    // 3) additive tracers / beams
    this._drawBeams();
    // 4) first-person viewmodel on top
    this._fillList(this.vmList, false);
    if (flash && flash > 0.004) {
      var c = tintColor || [1, 1, 1];
      ctx.save();
      ctx.globalAlpha = Math.min(1, flash);
      ctx.fillStyle = rgbStr(c[0] * 255, c[1] * 255, c[2] * 255);
      ctx.fillRect(0, 0, this.lrW, this.lrH);
      ctx.restore();
    }
    resetList(this.slabList); resetList(this.mainList); resetList(this.vmList);

    // ---- adaptive quality: keep the software rasterizer smooth on slow machines ----
    var now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    var ms = now - this._t0;
    if (ms > 0 && ms < 250) this._ftAvg = this._ftAvg * 0.92 + ms * 0.08;
    this._frameN++;
    if (this._frameN % 40 === 0) {
      if (this._ftAvg > 30 && this._autoScale < 2.8) {
        this._autoScale = Math.min(2.8, this._autoScale * 1.22);
        this.resize();
      } else if (this._ftAvg < 12 && this._autoScale > 1.02) {
        this._autoScale = Math.max(1, this._autoScale / 1.22);
        this.resize();
      }
    }
  },

  _paintPoly: function (L, t, isWorld) {
    var ctx = this.ctx, o = t * STRIDE, cnt = L.n[t];
    var col = L.c[t];
    var r = (col >> 16) & 255, g = (col >> 8) & 255, b = col & 255;
    if (isWorld) {
      var fog = this.fogColor, d = L.d, fd = d[t], f = (fd - 36) / 105;
      if (f > 0.02) {
        if (f > 0.85) f = 0.85;
        r = r + (fog[0] * 255 - r) * f;
        g = g + (fog[1] * 255 - g) * f;
        b = b + (fog[2] * 255 - b) * f;
      }
      var l = 0.299 * r + 0.587 * g + 0.114 * b;
      r = (l + (r - l) * 1.12) * 1.04;
      g = (l + (g - l) * 1.12) * 1.04;
      b = (l + (b - l) * 1.12) * 1.04;
    }
    var arrX = L.x;
    ctx.fillStyle = this._colStr(r, g, b);
    ctx.beginPath();
    ctx.moveTo(arrX[o], arrX[o + 1]);
    for (var v = 1; v < cnt; v++) ctx.lineTo(arrX[o + v * 2], arrX[o + v * 2 + 1]);
    ctx.closePath();
    ctx.fill();
  },

  _paintBill: function (q) {
    var ctx = this.ctx;
    var c = CS.hexToRGB(q.c);
    var alpha = Math.max(0, Math.min(1, q.a));
    ctx.save();
    ctx.globalCompositeOperation = (q.k === 3 || q.add) ? 'lighter' : 'source-over';
    ctx.globalAlpha = alpha;
    ctx.fillStyle = rgbStr(c[0] * 255, c[1] * 255, c[2] * 255);
    ctx.beginPath();
    ctx.arc(q.x, q.y, q.r, 0, Math.PI * 2);
    ctx.fill();
    if (q.k === 1 && q.r > 4) {
      ctx.globalAlpha = alpha * 0.5;
      ctx.beginPath();
      ctx.arc(q.x - q.r * 0.5, q.y + q.r * 0.3, q.r * 0.7, 0, Math.PI * 2);
      ctx.arc(q.x + q.r * 0.4, q.y - q.r * 0.35, q.r * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  },

  _fillList: function (L, isWorld) {
    var n = L.count;
    if (!n) return;
    if (!this._order) this._order = [];
    var order = this._order, d = L.d, i;
    order.length = 0;
    for (i = 0; i < n; i++) order.push(i);
    order.sort(function (a, b) { return d[b] - d[a]; });
    for (var k = 0; k < n; k++) this._paintPoly(L, order[k], isWorld);
    this.stats.draws += n;
  },

  /* paint opaque polys and billboards together, far -> near, so effects are
     occluded by geometry exactly like a depth buffer would do */
  _fillMerged: function (L, bills) {
    var n = L.count, m = bills.length, i;
    if (!n && !m) return;
    if (!this._orderMerged) this._orderMerged = [];
    var order = this._orderMerged, d = L.d;
    order.length = 0;
    for (i = 0; i < n; i++) order.push(i);
    order.sort(function (a, b) { return d[b] - d[a]; });
    var pi = 0, bi = 0;
    while (pi < n || bi < m) {
      var takePoly;
      if (pi >= n) takePoly = false;
      else if (bi >= m) takePoly = true;
      else takePoly = (L.d[order[pi]] >= bills[bi].d);
      if (takePoly) this._paintPoly(L, order[pi++], true);
      else this._paintBill(bills[bi++]);
    }
    this.stats.draws += n + m;
  },

  _colStr: function (r, g, b) {
    r = r | 0; g = g | 0; b = b | 0;
    if (r < 0) r = 0; else if (r > 255) r = 255;
    if (g < 0) g = 0; else if (g > 255) g = 255;
    if (b < 0) b = 0; else if (b > 255) b = 255;
    var k = (r << 16) | (g << 8) | b;
    var s = this._colCache[k];
    if (s === undefined) {
      if (this._colCacheN > 8000) { this._colCache = Object.create(null); this._colCacheN = 0; }
      s = rgbStr(r, g, b); this._colCache[k] = s; this._colCacheN++;
    }
    return s;
  },

  _sortBills: function () {
    var L = this._bills, m = this.view;
    var list = this._billSort || (this._billSort = []);
    list.length = 0;
    if (!L.length) return list;
    var eye = this.eye, f = this._focal, W = this.lrW, H = this.lrH;
    for (var i = 0; i < L.length; i++) {
      var b = L[i];
      var dx = b.x - eye.x, dy = b.y - eye.y, dz = b.z - eye.z;
      var vx = m[0] * dx + m[4] * dy + m[8] * dz;
      var vy = m[1] * dx + m[5] * dy + m[9] * dz;
      var vz = m[2] * dx + m[6] * dy + m[10] * dz;
      if (vz > -0.15) continue;
      var dr = -vz;
      var px = W * 0.5 + vx * f / dr, py = H * 0.5 - vy * f / dr;
      var rad = Math.max(1.2, (Math.max(b.w, b.h) * 0.5) * f / dr);
      if (py + rad < 0 || py - rad > H || px + rad < 0 || px - rad > W) continue;
      list.push({ x: px, y: py, r: rad, c: b.c, a: b.a, k: b.k, add: b.add, d: dr });
    }
    list.sort(function (p, q) { return q.d - p.d; });
    return list;
  },

  _drawBeams: function () {
    var L = this._beams, m = this.view;
    if (!L.length) return;
    var eye = this.eye, f = this._focal, W = this.lrW, H = this.lrH;
    var ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var i = 0; i < L.length; i++) {
      var b = L[i];
      var dx = b.ax - eye.x, dy = b.ay - eye.y, dz = b.az - eye.z;
      var vax = m[0] * dx + m[4] * dy + m[8] * dz, vay = m[1] * dx + m[5] * dy + m[9] * dz, vaz = m[2] * dx + m[6] * dy + m[10] * dz;
      dx = b.bx - eye.x; dy = b.by - eye.y; dz = b.bz - eye.z;
      var vbx = m[0] * dx + m[4] * dy + m[8] * dz, vby = m[1] * dx + m[5] * dy + m[9] * dz, vbz = m[2] * dx + m[6] * dy + m[10] * dz;
      if (vaz > -0.1 || vbz > -0.1) continue;
      var da = -vaz, db = -vbz;
      var ax2 = W * 0.5 + vax * f / da, ay2 = H * 0.5 - vay * f / da;
      var bx2 = W * 0.5 + vbx * f / db, by2 = H * 0.5 - vby * f / db;
      var c = CS.hexToRGB(b.c);
      ctx.globalAlpha = Math.max(0, Math.min(1, b.al || 0.6));
      ctx.strokeStyle = rgbStr(c[0] * 255, c[1] * 255, c[2] * 255);
      ctx.lineWidth = Math.max(1, (b.w * f) / Math.max(0.5, (da + db) * 0.5));
      ctx.beginPath();
      ctx.moveTo(ax2, ay2);
      ctx.lineTo(bx2, by2);
      ctx.stroke();
    }
    ctx.restore();
  },

  project: function (p) {
    var m = this.vp, x = p.x, y = p.y, z = p.z;
    var cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    var cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    var cz = m[2] * x + m[6] * y + m[10] * z + m[14];
    var cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 0.001) return { x: 0, y: 0, z: -1, visible: false };
    var c = this.canvas;
    return {
      x: (cx / cw * 0.5 + 0.5) * (c.clientWidth || 1280),
      y: (1 - (cy / cw * 0.5 + 0.5)) * (c.clientHeight || 720),
      z: cw, visible: true
    };
  }
};

})(window.CS);
