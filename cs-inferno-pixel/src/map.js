/* =========================================================================
   map.js 閳?de_inferno_pixel  (owner: MAPPER)
   PURE DATA ONLY: no rendering, no CS.Game, no CS.Audio, no DOM access.
   Exports window.CS.MAP exactly per CONTRACT.md 鎼?1.

   Pixel-box de_inferno-like layout (axis aligned boxes, metres, Y up, y=0 ground):
     T spawn (6,-26) SE   -> banana (west) -> B site (-25,-3) W with ruins behind
                          -> mid -> top mid -> A short -> A site (24,14) NE
                          -> apps (east edge) -> balcony -> A site
     CT spawn (-9,22) NW  -> CT ramp -> graveyard/A ; library -> ruins -> B ; ct-mid -> top mid
     A extras: pit (sunken -2.2m, stairs), graveyard, boiler ; B extras: ruins/construction

   Geometry notes:
   - `solids` : colliders (role: wall/floor/cover/step/ceil). Every walkable spot has a floor.
   - `decor`  : collide:false, pure visuals (window frames, beams, awnings, plants, stalls, roofs).
   - Wall bodies are generated from the walkable floor-plan, so everything is sealed.
   - `nav.links` is UNDIRECTED. Each edge is listed in BOTH directions so that AI code
     which stores only one direction still works; bots should dedupe/undirected-treat.
   ========================================================================= */
(function (CS) {
'use strict';

var SOLIDS = [], DECOR = [];
var WALL_H = 3.2;          /* wall top above local floor */
var CELL = 0.5;            /* raster cell */
var X0 = -32, Z0 = -30;    /* raster origin (lower corner of first cell) */
var NX = 128, NZ = 120;    /* raster size -> x in [-32,32], z in [-30,30] */
var NC = NX * NZ;

/* LCG so map generation is deterministic (JSON dump must be stable). */
var _seed = 1337;
function rnd() { _seed = (_seed * 1664525 + 1013904223) >>> 0; return _seed / 4294967296; }
function rr(a, b) { return a + (b - a) * rnd(); }

/* ------------------------------------------------------------------ */
/*  materials                                                          */
/* ------------------------------------------------------------------ */
var M = {
  sand: 0x9a7d55, sand2: 0xa88a5f, ochre: 0x8d7048,
  plaster: 0xb8b0a0, plaster2: 0xa9a294,
  terra: 0x8c4a36, terra2: 0x9a5540, terra3: 0x7a3f2e,
  wood: 0x5a4028, wood2: 0x6b4e30, wood3: 0x4a3520,
  crate: 0x9a7444, crate2: 0x7d5a32,
  barrel: 0x6b5240, stone: 0x7d7d78, stone2: 0x8d8d86,
  brick: 0x8a5b4a, brick2: 0x764a3b,
  green: 0x4a6b3a, green2: 0x3d5730,
  pit: 0x6a6a63, dirt: 0x6e6450, metal: 0x4f4a44,
  dark: 0x24201c, pane: 0x1c2028, leaf: 0x3f6b30, leaf2: 0x517a38
};

/* zone palette: floor + wall material group per area (distinct readability) */
var WGROUPS = [M.sand, M.plaster, M.brick, 0x8a6a4a, M.stone, M.sand2];
var ZONES = {
  tspawn: { floor: 0x7a6a52, wg: 0 },
  banana: { floor: 0x6f6656, wg: 3 },
  bsite: { floor: 0x7a5a48, wg: 2 },
  ruins: { floor: 0x736454, wg: 2 },
  library: { floor: 0x726a5e, wg: 1 },
  ctspawn: { floor: 0x8a8478, wg: 1 },
  ctmid: { floor: 0x7d7568, wg: 0 },
  topmid: { floor: 0x7d7568, wg: 0 },
  mid: { floor: 0x77706a, wg: 0 },
  arch: { floor: 0x6d6459, wg: 3 },
  ashort: { floor: 0x8a7a60, wg: 5 },
  asite: { floor: 0x9a8563, wg: 1 },
  grave: { floor: 0x6e6450, wg: 4 },
  ctramp: { floor: 0x847a68, wg: 5 },
  balcony: { floor: 0x6a5a48, wg: 3 },
  apps: { floor: 0x6a5438, wg: 3 },
  boiler: { floor: 0x6b6258, wg: 4 },
  pit: { floor: M.pit, wg: 4 }
};
var ZONE_KEYS = Object.keys(ZONES);
var ZONE_IDX = {};
for (var zk = 0; zk < ZONE_KEYS.length; zk++) ZONE_IDX[ZONE_KEYS[zk]] = zk;

/* ------------------------------------------------------------------ */
/*  floor plan (walkable rectangles).  Shared edge/overlap => open.    */
/*  A 1m gap between rectangles becomes a wall; explicit "door" rects  */
/*  bridge those gaps.                                                 */
/* ------------------------------------------------------------------ */
var R = [
  /* ---- T side ---- */
  { n: 't spawn', cn: 'T Spawn', x0: 1, x1: 15, z0: -29, z1: -22, y: 0, zone: 'tspawn' },
  { n: 'banana', cn: 'Banana', x0: -10, x1: 2, z0: -29, z1: -24, y: 0, zone: 'banana', ceil: 1 },
  { n: 'banana', cn: 'Banana', x0: -10, x1: -5, z0: -26, z1: -4, y: 0, zone: 'banana', ceil: 1 },
  { n: 'banana top', cn: 'Banana', x0: -17, x1: -5, z0: -10, z1: -4, y: 0, zone: 'banana' },
  /* ---- B side ---- */
  { n: 'b site', cn: 'B Site', x0: -31, x1: -18, z0: -12, z1: 3, y: 0, zone: 'bsite', site: 'B' },
  { n: 'ruins', cn: 'Ruins', x0: -31, x1: -18, z0: 4, z1: 12, y: 0, zone: 'ruins' },
  { n: 'construction', cn: 'Construction', x0: -23, x1: -18, z0: 4, z1: 8, y: 0, zone: 'ruins', noNode: 1 },
  { n: 'library', cn: 'CT Rotate', x0: -30, x1: -25, z0: 12, z1: 21, y: 0, zone: 'library', ceil: 1 },
  { n: 'library', cn: 'CT Rotate', x0: -30, x1: -20, z0: 20, z1: 24, y: 0, zone: 'library', ceil: 1 },
  /* ---- CT side ---- */
  { n: 'ct spawn', cn: 'CT Spawn', x0: -20, x1: 4, z0: 18, z1: 29, y: 0, zone: 'ctspawn' },
  { n: 'ct rotate', cn: 'CT Rotate', x0: -2, x1: 2, z0: 13, z1: 18, y: 0, zone: 'ctmid', ceil: 1 },
  { n: 'top mid', cn: 'Top Mid', x0: -2, x1: 10, z0: 8, z1: 13, y: 0, zone: 'topmid' },
  { n: 'ct ramp', cn: 'CT Rotate', x0: 4, x1: 19, z0: 21, z1: 25, y: 0, zone: 'ctramp', ceil: 1 },
  /* ---- mid ---- */
  { n: 'mid', cn: 'Mid', x0: 4, x1: 10, z0: -22, z1: 8, y: 0, zone: 'mid' },
  { n: 'arch', cn: 'Arch', x0: -17, x1: 4, z0: 0, z1: 4, y: 0, zone: 'arch', ceil: 1 },
  /* ---- A side ---- */
  { n: 'a short', cn: 'A Short', x0: 10, x1: 17, z0: 6, z1: 11, y: 0, zone: 'ashort' },
  { n: 'a site', cn: 'A Site', x0: 17, x1: 31, z0: 9, z1: 19, y: 0, zone: 'asite', site: 'A' },
  { n: 'graveyard', cn: 'Graveyard', x0: 17, x1: 31, z0: 19, z1: 29, y: 0, zone: 'grave', site: 'A' },
  { n: 'balcony', cn: 'Balcony', x0: 16, x1: 28, z0: -3, z1: 7, y: 0, zone: 'balcony' },
  { n: 'boiler', cn: 'Boiler', x0: 26, x1: 31, z0: 3, z1: 8, y: 0, zone: 'boiler', ceil: 1 },
  /* ---- T east ---- */
  { n: 'apps', cn: 'Apps', x0: 21, x1: 28, z0: -29, z1: -2, y: 0, zone: 'apps', ceil: 1 },
  { n: 'apps bottom', cn: 'Apps', x0: 15, x1: 22, z0: -28, z1: -24, y: 0, zone: 'apps', ceil: 1 },
  /* ---- pit (sunken) ---- */
  { n: 'pit', cn: 'Pit', x0: 11, x1: 15, z0: 12, z1: 17, y: -2.2, zone: 'pit' },
  { n: 'pit', cn: 'Pit', x0: 15, x1: 17, z0: 12, z1: 16.5, y: -2.2, zone: 'pit', noFloor: 1, noNode: 1 },

  /* ---- door rects (bridge the 1m wall gaps) ---- */
  { n: 'banana', cn: 'Banana', x0: -18.5, x1: -16, z0: -8, z1: -5, y: 0, zone: 'banana', isDoor: 1 },
  { n: 'arch', cn: 'Arch', x0: -18.5, x1: -16.5, z0: 0.5, z1: 3.5, y: 0, zone: 'arch', isDoor: 1 },
  { n: 'ruins', cn: 'Ruins', x0: -30, x1: -26, z0: 2, z1: 5, y: 0, zone: 'ruins', isDoor: 1 },
  { n: 'ruins', cn: 'Construction', x0: -22, x1: -19, z0: 2, z1: 5, y: 0, zone: 'ruins', isDoor: 1 },
  { n: 'balcony', cn: 'Balcony', x0: 20, x1: 24, z0: 6, z1: 10, y: 0, zone: 'balcony', isDoor: 1 },
  { n: 'boiler', cn: 'Boiler', x0: 27, x1: 30, z0: 7, z1: 10, y: 0, zone: 'boiler', isDoor: 1 }
];

/* ------------------------------------------------------------------ */
/*  helpers                                                            */
/* ------------------------------------------------------------------ */
function solid(x, y, z, w, h, d, color, role, extra) {
  var o = { x: x, y: y, z: z, w: w, h: h, d: d, color: color, rotY: 0, collide: true, role: role || 'wall' };
  if (extra) for (var k in extra) o[k] = extra[k];
  SOLIDS.push(o);
  return o;
}
function decor(x, y, z, w, h, d, color, extra) {
  var o = { x: x, y: y, z: z, w: w, h: h, d: d, color: color, rotY: 0, collide: false };
  if (extra) for (var k in extra) o[k] = extra[k];
  DECOR.push(o);
  return o;
}
function floorBox(Rr) {
  solid((Rr.x0 + Rr.x1) / 2, Rr.y - 0.5, (Rr.z0 + Rr.z1) / 2,
    Rr.x1 - Rr.x0, 1, Rr.z1 - Rr.z0, ZONES[Rr.zone].floor, 'floor', { y: Rr.y - 0.5 });
}
/* cell helpers */
function cellIndex(x, z) {
  var i = Math.round((x - X0) / CELL - 0.5), j = Math.round((z - Z0) / CELL - 0.5);
  return { i: i, j: j, idx: j * NX + i };
}
function inBounds(i, j) { return i >= 0 && i < NX && j >= 0 && j < NZ; }
function cellCenterX(i) { return X0 + CELL * (i + 0.5); }
function cellCenterZ(j) { return Z0 + CELL * (j + 0.5); }

/* ------------------------------------------------------------------ */
/*  rasterise the floor plan                                           */
/* ------------------------------------------------------------------ */
var walkY = new Float32Array(NC); for (var wi = 0; wi < NC; wi++) walkY[wi] = -999;
var walkZone = new Int16Array(NC);
var reg, rr2, a, b, i, j, cx, cz, ci;
for (rr2 = 0; rr2 < R.length; rr2++) {
  reg = R[rr2];
  var zi = ZONE_IDX[reg.zone];
  var i0 = Math.ceil((reg.x0 - X0) / CELL - 0.5 - 1e-6);
  var i1 = Math.floor((reg.x1 - X0) / CELL - 0.5 + 1e-6);
  var j0 = Math.ceil((reg.z0 - Z0) / CELL - 0.5 - 1e-6);
  var j1 = Math.floor((reg.z1 - Z0) / CELL - 0.5 + 1e-6);
  for (j = Math.max(0, j0); j <= Math.min(NZ - 1, j1); j++) {
    for (i = Math.max(0, i0); i <= Math.min(NX - 1, i1); i++) {
      var id = j * NX + i;
      if (walkY[id] > -100 && walkY[id] !== reg.y) {
        /* overlapping rects of different heights should never happen; keep lower */
        walkY[id] = Math.min(walkY[id], reg.y);
      } else {
        walkY[id] = reg.y;
      }
      walkZone[id] = zi;
    }
  }
}

/* ------------------------------------------------------------------ */
/*  floors                                                             */
/* ------------------------------------------------------------------ */
var floorRegions = [];
for (rr2 = 0; rr2 < R.length; rr2++) {
  reg = R[rr2];
  if (reg.noFloor) continue;
  floorRegions.push(reg);
  floorBox(reg);
}

/* ------------------------------------------------------------------ */
/*  nearest-zone flood fill over the solid mass (for wall colours)     */
/*  + distance from walkable (for roofs)                               */
/* ------------------------------------------------------------------ */
var zoneOf = new Int16Array(NC); for (wi = 0; wi < NC; wi++) zoneOf[wi] = -1;
var distOf = new Int16Array(NC); for (wi = 0; wi < NC; wi++) distOf[wi] = -1;
var queue = new Int32Array(NC);
var qh = 0, qt = 0;
for (wi = 0; wi < NC; wi++) {
  if (walkY[wi] > -100) { distOf[wi] = 0; zoneOf[wi] = walkZone[wi]; queue[qt++] = wi; }
}
while (qh < qt) {
  var cur = queue[qh++];
  var ci2 = cur % NX, cj = (cur - ci2) / NX;
  var nbrs = [];
  if (ci2 > 0) nbrs.push(cur - 1);
  if (ci2 < NX - 1) nbrs.push(cur + 1);
  if (cj > 0) nbrs.push(cur - NX);
  if (cj < NZ - 1) nbrs.push(cur + NX);
  for (var nn = 0; nn < nbrs.length; nn++) {
    var nb = nbrs[nn];
    if (distOf[nb] >= 0) continue;
    distOf[nb] = distOf[cur] + 1;
    zoneOf[nb] = zoneOf[cur];
    queue[qt++] = nb;
  }
}

/* wall base = lowest adjacent walkable floor (so pit walls reach the pit floor) */
var baseOf = new Float32Array(NC);
for (j = 0; j < NZ; j++) {
  for (i = 0; i < NX; i++) {
    var idx = j * NX + i;
    if (walkY[idx] > -100) continue;
    var lo = 0, found = false;
    for (var dj = -1; dj <= 1; dj++) {
      for (var di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        if (!inBounds(i + di, j + dj)) continue;
        var widx = (j + dj) * NX + (i + di);
        if (walkY[widx] > -100) {
          if (!found || walkY[widx] < lo) { lo = walkY[widx]; found = true; }
        }
      }
    }
    baseOf[idx] = found ? lo : 0;
  }
}

/* ------------------------------------------------------------------ */
/*  generate + merge wall bodies (all non-walkable cells are solid)    */
/* ------------------------------------------------------------------ */
var activeB = {};
for (j = 0; j < NZ; j++) {
  var rowOff = j * NX;
  var newActive = {};
  i = 0;
  while (i < NX) {
    var ci3 = rowOff + i;
    if (walkY[ci3] > -100) { i++; continue; }
    var col = WGROUPS[ZONES[ZONE_KEYS[zoneOf[ci3] < 0 ? 0 : zoneOf[ci3]]].wg];
    var b0 = baseOf[ci3];
    var iEnd = i;
    while (iEnd + 1 < NX) {
      var nidx = rowOff + iEnd + 1;
      if (walkY[nidx] > -100) break;
      var ncol = WGROUPS[ZONES[ZONE_KEYS[zoneOf[nidx] < 0 ? 0 : zoneOf[nidx]]].wg];
      if (ncol !== col || baseOf[nidx] !== b0) break;
      iEnd++;
    }
    var key = i + '|' + iEnd + '|' + col + '|' + b0;
    if (activeB[key]) {
      activeB[key].d += CELL;
      activeB[key].z += CELL * 0.5;
      newActive[key] = activeB[key];
    } else {
      var wb = {
        x: X0 + CELL * (i + iEnd + 1) * 0.5,
        y: (WALL_H + b0) * 0.5,
        z: Z0 + CELL * (j + 0.5),
        w: CELL * (iEnd - i + 1),
        h: WALL_H - b0,
        d: CELL,
        color: col, rotY: 0, collide: true, role: 'wall'
      };
      SOLIDS.push(wb);
      newActive[key] = wb;
    }
    i = iEnd + 1;
  }
  activeB = newActive;
}

/* ------------------------------------------------------------------ */
/*  ceilings for indoor zones                                          */
/* ------------------------------------------------------------------ */
for (rr2 = 0; rr2 < R.length; rr2++) {
  reg = R[rr2];
  if (!reg.ceil || reg.isDoor) continue;
  solid((reg.x0 + reg.x1) / 2, 3.45, (reg.z0 + reg.z1) / 2,
    reg.x1 - reg.x0, 0.5, reg.z1 - reg.z0, 0x4a4238, 'ceil');
}

/* ------------------------------------------------------------------ */
/*  pit stairs (6 steps, 0.3667 rise each, descending east->west)      */
/* ------------------------------------------------------------------ */
var PIT_RISE = 2.2 / 6;
for (var sk = 1; sk <= 6; sk++) {
  var sx0 = 15 + (sk - 1) * (2 / 6), sx1 = 15 + sk * (2 / 6);
  var top = -2.2 + sk * PIT_RISE;
  solid((sx0 + sx1) / 2, top - (top + 2.2) / 2, 14.25,
    sx1 - sx0, top + 2.2, 4.5, sk % 2 ? M.stone : M.stone2, 'step');
}

/* ------------------------------------------------------------------ */
/*  cover props (solid)                                                */
/* ------------------------------------------------------------------ */
function crate(x, z, w, h, d, color, yBase) {
  var yb = (yBase === undefined ? 0 : yBase);
  solid(x, yb + h / 2, z, w, h, d, color, 'cover');
}
function barrel(x, z, color, yBase) {
  var yb = (yBase === undefined ? 0 : yBase);
  solid(x, yb + 0.55, z, 0.82, 1.1, 0.82, color || M.barrel, 'cover');
}
function lowWall(x, z, w, h, d, color, yBase) {
  var yb = (yBase === undefined ? 0 : yBase);
  solid(x, yb + h / 2, z, w, h, d, color, 'cover');
}

/* A site / graveyard  (cover is kept against walls / between nav lanes so the
   nav graph can always route around it) */
crate(20.5, 12, 1.5, 1.2, 1.5, M.crate);
crate(27.5, 17.3, 1.6, 1.2, 1.6, M.crate2);
barrel(30.2, 10.6, M.barrel);
solid(30, 0.85, 5.6, 1.6, 1.7, 1.8, M.metal, 'cover');           /* the boiler itself */
/* graveyard tombstones (between nav lanes) */
crate(20.5, 22, 0.9, 0.95, 0.45, M.stone);
crate(24, 22, 0.9, 0.95, 0.45, M.stone2);
crate(27.5, 22, 0.9, 0.95, 0.45, M.stone);
crate(21.2, 24.8, 0.9, 0.95, 0.45, M.stone2);
crate(24.8, 24.8, 0.9, 0.95, 0.45, M.stone);
crate(28.2, 24.8, 0.9, 0.95, 0.45, M.stone2);
lowWall(19.5, 28.2, 3, 0.9, 0.5, M.stone);
crate(17.8, 27.8, 1.4, 1.2, 1.4, M.crate);
/* B site */
crate(-21.5, -9, 1.5, 1.2, 1.5, M.crate);
crate(-30.2, -11.6, 1.4, 1.2, 1.4, M.crate2);
crate(-30.3, 2.1, 1.3, 1.2, 1.3, M.crate);
lowWall(-19.6, 2.4, 2.4, 0.9, 0.7, M.stone);
barrel(-20.2, -11.2);
solid(-25.5, 0.7, -11.6, 2, 1.4, 2, M.crate2, 'cover');
/* ruins / construction */
crate(-27.5, 4.8, 1.4, 1.2, 1.4, M.crate2);
crate(-20.5, 11.5, 1.2, 1.2, 1.2, M.crate);
lowWall(-24.5, 5.2, 2.6, 0.9, 0.7, M.brick);
crate(-25.5, 11.6, 1.3, 1.2, 1.3, M.brick);
/* arch */
crate(-4, 0.7, 1.2, 1.2, 1.2, M.crate);
barrel(1, 3.4);
/* mid */
crate(8.5, -8, 1.3, 1.2, 1.3, M.crate);
crate(5.5, -16, 1.2, 1.2, 1.2, M.crate2);
lowWall(4.9, -2, 1.6, 0.9, 0.6, M.stone);
/* banana */
lowWall(-9.0, -20, 1.8, 0.9, 0.7, M.stone);
crate(-8.9, -13, 1.2, 1.2, 1.2, M.crate);
barrel(-6, -25.5);
crate(-13, -8.6, 1.4, 1.2, 1.4, M.crate);
lowWall(-12, -8.2, 2, 0.9, 0.6, M.stone);
/* apps */
crate(27.5, -20, 1.4, 1.2, 1.4, M.crate);
crate(21.7, -13, 1.2, 1.2, 1.2, M.crate2);
solid(21.7, 0.75, -23.5, 1.2, 1.5, 2.2, M.wood, 'cover');
/* balcony */
lowWall(16.6, 4, 1.2, 0.9, 3, M.brick);
crate(25, 0.4, 1.2, 1.2, 1.2, M.crate);
/* ct spawn */
crate(-17, 28.2, 1.4, 1.2, 1.4, M.crate);
crate(-3, 28.2, 1.4, 1.2, 1.4, M.crate2);
lowWall(-10, 18.5, 3, 0.9, 0.7, M.stone);
/* ct ramp */
barrel(8, 21.6);
crate(15.5, 24.4, 1.3, 1.2, 1.3, M.crate);
/* a short */
lowWall(12, 7.6, 2.4, 0.9, 0.7, M.stone);
crate(14, 10.2, 1.2, 1.2, 1.2, M.crate);
/* t spawn */
crate(12.5, -28.7, 1.4, 1.2, 1.4, M.crate);
crate(3, -28.7, 1.3, 1.2, 1.3, M.crate2);
barrel(2.3, -28.9);
/* pit */
crate(12.5, 13.5, 1.1, 1.1, 1.1, M.crate2, -2.2);
/* library */
solid(-29.4, 1.1, 15, 1, 2.2, 0.6, M.wood, 'cover');
solid(-29.4, 1.1, 18, 1, 2.2, 0.6, M.wood, 'cover');
/* top mid */
crate(8, 12, 1.2, 1.2, 1.2, M.crate);

/* blocking set for nav line-of-sight checks (walls + cover only) */
var blockers = [];
for (var bi = 0; bi < SOLIDS.length; bi++) {
  var bs = SOLIDS[bi];
  if (bs.role === 'wall' || bs.role === 'cover') blockers.push(bs);
}

/* ------------------------------------------------------------------ */
/*  decorative details (collide:false)                                 */
/* ------------------------------------------------------------------ */
/* window: wall running along x (plane faces +-z) */
function windowH(x, z, y, fw, fh) {
  fw = fw || 1.2; fh = fh || 1.2; y = (y === undefined ? 1.1 : y);
  var fr = M.wood3, pane = M.pane;
  decor(x - fw / 2 - 0.07, y + fh / 2, z, 0.14, fh, 0.16, fr);
  decor(x + fw / 2 + 0.07, y + fh / 2, z, 0.14, fh, 0.16, fr);
  decor(x, y - 0.07, z, fw + 0.28, 0.14, 0.18, M.wood2);
  decor(x, y + fh + 0.07, z, fw + 0.28, 0.14, 0.18, M.wood2);
  decor(x, y + fh / 2, z + 0.02, fw, fh, 0.09, pane);
}
/* window: wall running along z (plane faces +-x) */
function windowV(x, z, y, fw, fh) {
  fw = fw || 1.2; fh = fh || 1.2; y = (y === undefined ? 1.1 : y);
  var fr = M.wood3, pane = M.pane;
  decor(x, y + fh / 2, z - fw / 2 - 0.07, 0.16, fh, 0.14, fr);
  decor(x, y + fh / 2, z + fw / 2 + 0.07, 0.16, fh, 0.14, fr);
  decor(x, y - 0.07, z, 0.18, 0.14, fw + 0.28, M.wood2);
  decor(x, y + fh + 0.07, z, 0.18, 0.14, fw + 0.28, M.wood2);
  decor(x + 0.02, y + fh / 2, z, 0.09, fh, fw, pane);
}
var winCount = 0;
function winSet(list) {
  for (var q = 0; q < list.length; q++) {
    var wd = list[q];
    if (wd[0] === 'h') windowH(wd[1], wd[2], wd[3], wd[4], wd[5]);
    else windowV(wd[1], wd[2], wd[3], wd[4], wd[5]);
    winCount++;
  }
}
winSet([
  /* T spawn (face of north wall z=-22.06, inside room) */
  ['h', 3, -22.06, 1.15, 1.2, 1.2], ['h', 4, -28.94, 1.15, 1.2, 1.2], ['h', 8, -28.94, 1.15, 1.2, 1.2], /* CT spawn */
  ['h', -16, 28.94, 1.15, 1.2, 1.2], ['h', -6, 28.94, 1.15, 1.2, 1.2], 
  ['h', -16, 18.06, 1.15, 1.2, 1.2], ['h', -12, 18.06, 1.15, 1.2, 1.2], ['h', -8, 18.06, 1.15, 1.2, 1.2], 
  ['v', -19.94, 19, 1.15, 1.2, 1.2], ['v', -19.94, 26, 1.15, 1.2, 1.2],
  /* graveyard / A site */
  ['h', 19, 28.94, 1.15, 1.2, 1.2], ['v', 30.94, 21, 1.15, 1.2, 1.2], ['v', 30.94, 25, 1.15, 1.2, 1.2],
  ['v', 30.94, 11, 1.15, 1.2, 1.2], ['v', 30.94, 13.5, 1.15, 1.2, 1.2], 
  ['h', 18.2, 9.06, 1.1, 1.2, 1.2], ['h', 25.5, 9.06, 1.1, 1.2, 1.2],
  ['v', 30.94, 4.5, 1.1, 1.2, 1.2], ['v', 30.94, 6.5, 1.1, 1.2, 1.2],
  /* mid */
  ['v', 9.94, -12, 1.15, 1.2, 1.2], ['v', 9.94, 3, 1.15, 1.2, 1.2],
  ['v', 4.06, -18, 1.15, 1.2, 1.2], ['v', 4.06, -10, 1.15, 1.2, 1.2], /* banana */
  ['v', -9.94, -16, 1.15, 1.2, 1.2],
  ['v', -5.06, -20, 1.15, 1.2, 1.2], ['v', -5.06, -14, 1.15, 1.2, 1.2],
  ['h', -13, -4.06, 1.15, 1.2, 1.2], ['h', -8, -4.06, 1.15, 1.2, 1.2],
  /* apps */
  ['v', 27.94, -25, 1.15, 1.2, 1.2], ['v', 27.94, -18, 1.15, 1.2, 1.2], ['v', 27.94, -10, 1.15, 1.2, 1.2],
  ['v', 21.06, -20, 1.15, 1.2, 1.2], ['v', 21.06, -8, 1.15, 1.2, 1.2],
  /* arch */
  ['h', -12, 4.06, 1.1, 1.2, 1.2], ['h', -6, 4.06, 1.1, 1.2, 1.2], 
  /* B site */
  ['v', -30.94, -9, 1.15, 1.2, 1.2], ['v', -30.94, -5, 1.15, 1.2, 1.2], ['v', -30.94, 0, 1.15, 1.2, 1.2],
  ['h', -29, -11.94, 1.15, 1.2, 1.2], ['h', -25, -11.94, 1.15, 1.2, 1.2], ['h', -21, -11.94, 1.15, 1.2, 1.2],
  /* ruins / library */
  ['v', -17.94, 6, 1.1, 1.2, 1.2], ['v', -17.94, 10, 1.1, 1.2, 1.2],
  ['v', -29.94, 15, 1.0, 1.2, 1.2], ['v', -29.94, 18, 1.0, 1.2, 1.2],
  /* boiler */
  ['v', 30.94, 4.6, 1.0, 1.2, 1.2], ['v', 30.94, 6.8, 1.0, 1.2, 1.2]
]);

/* awnings: green canvas over key doorways / balconies */
function awning(x, z, w, d, y, color) {
  y = (y === undefined ? 2.6 : y);
  color = color || M.green;
  decor(x, y, z, w, 0.14, d, color);
  decor(x - w / 2 + 0.2, y - 0.5, z, 0.14, 1.0, 0.14, M.wood);
  decor(x + w / 2 - 0.2, y - 0.5, z, 0.14, 1.0, 0.14, M.wood);
  decor(x, y - 0.14, z + d / 2 - 0.05, w, 0.1, 0.12, M.green2);
}
awning(22, 9.35, 4.2, 1.2, 2.62, M.green);       /* A site south doors */
awning(28.5, 9.35, 3.2, 1.2, 2.62, M.terra2);    /* boiler -> A */
awning(24.5, -25.6, 3.4, 1.2, 2.62, M.green2);   /* T spawn -> apps */
awning(-17.2, -6.5, 1.2, 3.2, 2.62, M.terra);    /* banana -> B */
awning(-17.6, 2, 1.2, 3.2, 2.62, M.terra3);      /* arch -> B */
awning(5, -22.6, 5.0, 1.2, 2.62, M.terra2);      /* T spawn -> mid */
awning(23.8, 7.2, 4.2, 1.2, 2.62, M.green);      /* balcony -> A */

/* market stalls (non colliding): 4 posts + canopy + counter */
function stall(x, z, w, d, canopyCol) {
  var hgt = 2.25;
  decor(x - w / 2 + 0.12, hgt / 2, z - d / 2 + 0.12, 0.16, hgt, 0.16, M.wood);
  decor(x + w / 2 - 0.12, hgt / 2, z - d / 2 + 0.12, 0.16, hgt, 0.16, M.wood);
  decor(x - w / 2 + 0.12, hgt / 2, z + d / 2 - 0.12, 0.16, hgt, 0.16, M.wood);
  decor(x + w / 2 - 0.12, hgt / 2, z + d / 2 - 0.12, 0.16, hgt, 0.16, M.wood);
  decor(x, hgt, z, w + 0.3, 0.12, d + 0.3, canopyCol || M.terra);
  decor(x, 0.55, z + d / 2 - 0.25, w - 0.4, 1.1, 0.5, M.wood2);
  decor(x, 1.12, z + d / 2 - 0.25, w - 0.3, 0.1, 0.42, M.crate);
  decor(x - w / 2 + 0.12, hgt + 0.12, z - d / 2 + 0.12, 0.2, 0.12, 0.2, M.wood3);
}
stall(-28, -10.4, 2.4, 1.6, M.terra2);
stall(-19.5, 1.2, 2.2, 1.5, M.terra3);
stall(28.2, 15.2, 2.2, 1.5, M.terra);

/* wooden ceiling beams in covered corridors */
function beamX(x, z, w) { decor(x, 2.95, z, w, 0.22, 0.3, M.wood); }
function beamZ(x, z, d) { decor(x, 2.95, z, 0.3, 0.22, d, M.wood); }
beamX(-7.5, -22, 5); beamX(-7.5, -14, 5); beamX(-7.5, -8, 5);
beamZ(24.5, -20, 7); beamZ(24.5, -12, 7); beamZ(24.5, -5, 7);
beamZ(-12, 2, 4); beamZ(-4, 2, 4); beamZ(2, 2, 4);
beamX(0, 15.5, 4); beamX(-27.5, 16.5, 5); beamX(-27.5, 20.5, 5);
beamZ(27.5, 5.5, 5); beamZ(12, 23, 4); beamZ(17, 23, 4);

/* plants / pots at wall bases */
function plant(x, z, scale) {
  var s = scale || 1;
  decor(x, 0.28 * s, z, 0.5 * s, 0.55 * s, 0.5 * s, M.terra3);
  decor(x, 0.85 * s, z, 0.85 * s, 0.7 * s, 0.85 * s, M.leaf);
  decor(x + 0.12 * s, 1.15 * s, z - 0.1 * s, 0.5 * s, 0.4 * s, 0.5 * s, M.leaf2);
}
plant(-16.2, -9.2);
plant(30.2, 17.2); plant(17.6, 10.2); plant(17.4, 16.8);
plant(-30.1, -6); plant(-30.2, 1.5); plant(-18.3, 8.8);
plant(27.8, -28); plant(20.6, -5.5); plant(27.6, 5.6);
plant(-19.4, 22.5); plant(-19.5, 27.5);
plant(2.6, -28.6); plant(14.4, -28.6); plant(30.3, 24.5);
/* hanging/roof greenery + rooftop details */
function roofStrip(x, z, w, d, color) { decor(x, 3.55, z, w, 0.35, d, color || M.terra); }
roofStrip(-7.5, -27, 12, 3, M.terra);
roofStrip(24.5, -16, 6, 22, M.terra2);
roofStrip(-12, 2, 12, 4, M.terra3);
roofStrip(-27.5, 16.5, 5, 8, M.terra2);
roofStrip(7, 10.5, 12, 5, M.terra);
roofStrip(24, 14, 14, 10, M.terra2);
roofStrip(-24.5, -4.5, 13, 15, M.terra3);
roofStrip(-24.5, 8, 13, 8, M.terra);
roofStrip(24, 23, 14, 10, M.terra3);
/* small chimneys / vents on roofs */
function chimney(x, z) {
  decor(x, 3.9, z, 0.7, 0.9, 0.7, M.brick);
  decor(x, 4.4, z, 0.9, 0.15, 0.9, M.stone);
}
chimney(-22, 6); chimney(-24, 9); chimney(25, 16); chimney(-18, -1); chimney(20, 23); chimney(-9, 12);

/* terracotta roof auto-generation over the deep building mass */
var roofPal = [M.terra, M.terra2, M.terra3];
var activeR = {};
for (j = 0; j < NZ; j++) {
  var rowR = j * NX;
  var newR = {};
  i = 0;
  while (i < NX) {
    var ri = rowR + i;
    if (walkY[ri] > -100 || distOf[ri] < 10) { i++; continue; }
    var rcol = roofPal[(zoneOf[ri] < 0 ? 0 : zoneOf[ri]) % 3];
    var iE = i;
    while (iE + 1 < NX) {
      var ni = rowR + iE + 1;
      if (walkY[ni] > -100 || distOf[ni] < 10) break;
      if (roofPal[(zoneOf[ni] < 0 ? 0 : zoneOf[ni]) % 3] !== rcol) break;
      iE++;
    }
    var rkey = i + '|' + iE + '|' + rcol;
    if (activeR[rkey]) {
      activeR[rkey].d += CELL; activeR[rkey].z += CELL * 0.5; newR[rkey] = activeR[rkey];
    } else {
      var rb = decor(X0 + CELL * (i + iE + 1) * 0.5, 3.3, Z0 + CELL * (j + 0.5),
        CELL * (iE - i + 1), 0.24, CELL, rcol, { role: 'roof' });
      newR[rkey] = rb;
    }
    i = iE + 1;
  }
  activeR = newR;
}

/* ------------------------------------------------------------------ */
/*  spawns / sites / buyzones / callouts                               */
/* ------------------------------------------------------------------ */
var SPAWNS = {
  T: [
    { x: 4, y: 0, z: -25.5, yaw: 0 },
    { x: 6.5, y: 0, z: -26.5, yaw: 0 },
    { x: 9, y: 0, z: -25.5, yaw: 0 },
    { x: 11.5, y: 0, z: -24.5, yaw: 0 },
    { x: 6.5, y: 0, z: -23.8, yaw: 0 }
  ],
  CT: [
    { x: -17, y: 0, z: 21.5, yaw: Math.PI },
    { x: -13, y: 0, z: 25, yaw: Math.PI },
    { x: -9, y: 0, z: 22, yaw: Math.PI },
    { x: -5, y: 0, z: 25.5, yaw: Math.PI },
    { x: -1, y: 0, z: 21.5, yaw: Math.PI }
  ]
};
var SITES = {
  A: { center: { x: 24, y: 0, z: 14 }, plantRadius: 4.5, label: 'A' },
  B: { center: { x: -25, y: 0, z: -3 }, plantRadius: 4.5, label: 'B' }
};
var BUYZONES = {
  T: { center: { x: 6, y: 0, z: -26 }, radius: 9 },
  CT: { center: { x: -9, y: 0, z: 22 }, radius: 9 }
};
var CALLOUTS = [
  { name: 'T Spawn', x: 6, z: -25 },
  { name: 'CT Spawn', x: -9, z: 23 },
  { name: 'A Site', x: 24, z: 14 },
  { name: 'B Site', x: -25, z: -3 },
  { name: 'Banana', x: -7.5, z: -18 },
  { name: 'Banana Top', x: -12, z: -7 },
  { name: 'Mid', x: 7, z: 1 },
  { name: 'Top Mid', x: 4, z: 10.5 },
  { name: 'Arch', x: -7, z: 2 },
  { name: 'A Short', x: 13, z: 8.5 },
  { name: 'Apps', x: 24.5, z: -13 },
  { name: 'Apps Bottom', x: 18, z: -26 },
  { name: 'Balcony', x: 22, z: 2 },
  { name: 'Pit', x: 15, z: 13.5 },
  { name: 'Graveyard', x: 25, z: 23 },
  { name: 'Boiler', x: 29, z: 5.5 },
  { name: 'Ruins', x: -28, z: 7 },
  { name: 'Construction', x: -21, z: 9.5 },
  { name: 'CT Rotate', x: 12, z: 23 },
  { name: 'Library', x: -27.5, z: 16 },
  { name: 'CT Ramp', x: 8, z: 23.5 }
];

/* ------------------------------------------------------------------ */
/*  navigation graph                                                    */
/* ------------------------------------------------------------------ */
var navNodes = [];
var MIN_NODE_DIST = 1.9;

function pointInBlocker(x, z, margin) {
  margin = margin || 0;
  for (var q = 0; q < SOLIDS.length; q++) {
    var s = SOLIDS[q];
    if (s.role !== 'wall' && s.role !== 'cover') continue;
    if (x > s.x - s.w / 2 - margin && x < s.x + s.w / 2 + margin &&
      z > s.z - s.d / 2 - margin && z < s.z + s.d / 2 + margin) return true;
  }
  return false;
}
function cellWalkableAt(x, z) {
  var c = cellIndex(x, z);
  if (!inBounds(c.i, c.j)) return false;
  return walkY[c.idx] > -100;
}
function nodeTooClose(x, z, y) {
  for (var q = 0; q < navNodes.length; q++) {
    var nd = navNodes[q];
    var dx = nd.x - x, dz = nd.z - z, dy = nd.y - y;
    if (dx * dx + dz * dz + dy * dy < MIN_NODE_DIST * MIN_NODE_DIST) return true;
  }
  return false;
}
function coverNear(x, z) {
  for (var q = 0; q < SOLIDS.length; q++) {
    var s = SOLIDS[q];
    if (s.role !== 'cover') continue;
    var dx = Math.max(Math.abs(x - s.x) - s.w / 2, 0);
    var dz = Math.max(Math.abs(z - s.z) - s.d / 2, 0);
    if (dx * dx + dz * dz < 1.0) return 1;
  }
  return 0;
}
function coverDist(x, z) {
  var best = 1e9;
  for (var q = 0; q < SOLIDS.length; q++) {
    var s = SOLIDS[q];
    if (s.role !== 'cover') continue;
    var ddx = Math.max(Math.abs(x - s.x) - s.w / 2, 0);
    var ddz = Math.max(Math.abs(z - s.z) - s.d / 2, 0);
    var dd = Math.sqrt(ddx * ddx + ddz * ddz);
    if (dd < best) best = dd;
  }
  return best;
}
function pushNode(x, z, y, nm, site, force) {
  if (!force) {
    if (!cellWalkableAt(x, z)) return null;
    if (pointInBlocker(x, z, 0.42)) return null;
    if (coverDist(x, z) < 0.3) return null;
    if (nodeTooClose(x, z, y)) return null;
  }
  var nd = { id: navNodes.length, x: x, y: y, z: z, cover: coverNear(x, z), site: site || null, name: nm };
  navNodes.push(nd);
  return nd;
}

/* manual anchors first (doors/chokepoints, stairs, site centres, spawns).
   These are forced even if a cover prop is close: they are key waypoints. */
var MANUAL = [
  [6, -25, 0, 't spawn', null], [-9, 22, 0, 'ct spawn', null],
  [24, 14, 0, 'a site', 'A'], [-25, -3, 0, 'b site', 'B'],
  [-17.25, -6.5, 0, 'banana', null],
  /* Keep the Arch doorway waypoint on the clear side of the B-site low wall. */
  [-17.5, 1.25, 0, 'arch', null],
  [-28, 3.5, 0, 'ruins', null], [-20.5, 3.5, 0, 'construction', null],
  [22, 8, 0, 'a site', 'A'], [28.5, 8.5, 0, 'boiler', null],
  [13, 14.5, -2.2, 'pit', null], [15.8, 14.2, -1.1, 'pit', null], [16.85, 14.2, 0, 'pit', null],
  [7, -20, 0, 'mid', null], [7, 6, 0, 'mid', null],
  [-26.5, -6, 0, 'b site', 'B'], [25, 17, 0, 'a site', 'A'],
  [-9.5, -25, 0, 'banana', null], [-3, -25, 0, 'banana', null],
  /* doorway / chokepoint waypoints */
  [17, 10, 0, 'a short', null], [10, 7, 0, 'a short', null], [10, 9.5, 0, 'a short', null],
  [4, 2, 0, 'arch', null], [7, -22, 0, 'mid', null],
  [1.5, -26.5, 0, 'banana', null], [15, -26, 0, 'apps', null], [21.5, -26, 0, 'apps', null],
  [24.5, -2.5, 0, 'balcony', null], [27, 5, 0, 'boiler', null],
  [18, 23, 0, 'graveyard', null], [4, 23, 0, 'ct rotate', null],
  [-20, 22, 0, 'ct spawn', null], [-27.5, 20.5, 0, 'library', null], [-27.5, 12, 0, 'ruins', null],
  [0, 18, 0, 'ct rotate', null], [0, 13, 0, 'top mid', null],
  [24, 19, 0, 'graveyard', null], [28.5, 13, 0, 'a site', 'A']
];
for (rr2 = 0; rr2 < MANUAL.length; rr2++) {
  var mm = MANUAL[rr2];
  var forced = { id: navNodes.length, x: mm[0], y: mm[2], z: mm[1], cover: coverNear(mm[0], mm[1]), site: mm[4], name: mm[3] };
  navNodes.push(forced);
}

/* auto grid nodes per floor-plan rect */
var NODE_STEP = 3.2;
for (rr2 = 0; rr2 < R.length; rr2++) {
  reg = R[rr2];
  if (reg.noNode) continue;
  var rw = reg.x1 - reg.x0, rd = reg.z1 - reg.z0;
  var nx = Math.max(1, Math.floor(rw / NODE_STEP));
  var nz = Math.max(1, Math.floor(rd / NODE_STEP));
  for (a = 0; a < nx; a++) {
    for (b = 0; b < nz; b++) {
      var nxp = reg.x0 + rw * (a + 0.5) / nx;
      var nzp = reg.z0 + rd * (b + 0.5) / nz;
      /* keep away from outer boundary of thin rects */
      if (rw > 2.6 && (nxp < reg.x0 + 0.85 || nxp > reg.x1 - 0.85)) continue;
      if (rd > 2.6 && (nzp < reg.z0 + 0.85 || nzp > reg.z1 - 0.85)) continue;
      pushNode(nxp, nzp, reg.y, reg.n, reg.site, false);
    }
  }
}

/* 2D segment vs axis aligned box */
function segHitsBox(ax, az, bx, bz, bx0, bx1, bz0, bz1) {
  var dx = bx - ax, dz = bz - az;
  var t0 = 0, t1 = 1;
  if (Math.abs(dx) < 1e-9) { if (ax <= bx0 || ax >= bx1) return false; }
  else {
    var ta = (bx0 - ax) / dx, tb = (bx1 - ax) / dx;
    if (ta > tb) { var tt = ta; ta = tb; tb = tt; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 >= t1) return false;
  }
  if (Math.abs(dz) < 1e-9) { if (az <= bz0 || az >= bz1) return false; }
  else {
    var tc = (bz0 - az) / dz, td = (bz1 - az) / dz;
    if (tc > td) { var te = tc; tc = td; td = te; }
    if (tc > t0) t0 = tc;
    if (td < t1) t1 = td;
    if (t0 >= t1) return false;
  }
  return true;
}
function segClear(ax, az, bx, bz, margin) {
  margin = margin || 0;
  for (var q = 0; q < blockers.length; q++) {
    var s = blockers[q];
    if (segHitsBox(ax, az, bx, bz,
      s.x - s.w / 2 - margin, s.x + s.w / 2 + margin,
      s.z - s.d / 2 - margin, s.z + s.d / 2 + margin)) return false;
  }
  return true;
}
function dist3(a, b) {
  var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/* build links: undirected, but each edge is stored in BOTH directions */
var LINK_DIST = 6.4, LINK_DY = 1.3, LINK_REPAIR = 8.8, LINK_REPAIR_DY = 2.6;
var adj = [];
for (i = 0; i < navNodes.length; i++) adj.push([]);
var rawLinks = [];
for (i = 0; i < navNodes.length; i++) {
  for (j = i + 1; j < navNodes.length; j++) {
    var ni = navNodes[i], nj = navNodes[j];
    var dx2 = nj.x - ni.x, dz2 = nj.z - ni.z, dy2 = nj.y - ni.y;
    var d2 = Math.sqrt(dx2 * dx2 + dz2 * dz2 + dy2 * dy2);
    if (d2 > LINK_DIST) continue;
    if (Math.abs(dy2) > LINK_DY) continue;
    if (!segClear(ni.x, ni.z, nj.x, nj.z, 0.34)) continue;
    rawLinks.push([i, j]);
    adj[i].push(j); adj[j].push(i);
  }
}

/* connectivity repair: bridge any disconnected cluster with the shortest
   clear edge (<= LINK_REPAIR). Then keep only the main component. */
function computeComp() {
  var c = new Int16Array(navNodes.length);
  for (var q = 0; q < c.length; q++) c[q] = -1;
  var roots = [], sizes = [];
  for (var s0 = 0; s0 < navNodes.length; s0++) {
    if (c[s0] >= 0) continue;
    var stack = [s0]; c[s0] = s0; var size = 0;
    while (stack.length) {
      var v = stack.pop(); size++;
      for (var e = 0; e < adj[v].length; e++) {
        var u = adj[v][e];
        if (c[u] < 0) { c[u] = s0; stack.push(u); }
      }
    }
    roots.push(s0); sizes.push(size);
  }
  var best = 0;
  for (var r2 = 1; r2 < sizes.length; r2++) if (sizes[r2] > sizes[best]) best = r2;
  return { comp: c, roots: roots, bestRoot: roots[best], n: roots.length };
}
for (var rep = 0; rep < 60; rep++) {
  var cc = computeComp();
  if (cc.n <= 1) break;
  var mainRoot = cc.bestRoot;
  var bd = 1e9, bi2 = -1, bj2 = -1;
  for (i = 0; i < navNodes.length; i++) {
    for (j = i + 1; j < navNodes.length; j++) {
      if (cc.comp[i] === mainRoot && cc.comp[j] === mainRoot) continue;
      if (cc.comp[i] !== mainRoot && cc.comp[j] !== mainRoot) continue;
      var d3 = dist3(navNodes[i], navNodes[j]);
      if (d3 >= bd || d3 > LINK_REPAIR) continue;
      if (Math.abs(navNodes[i].y - navNodes[j].y) > LINK_REPAIR_DY) continue;
      if (!segClear(navNodes[i].x, navNodes[i].z, navNodes[j].x, navNodes[j].z, 0.34)) continue;
      bd = d3; bi2 = i; bj2 = j;
    }
  }
  if (bi2 < 0) break;
  rawLinks.push([bi2, bj2]);
  adj[bi2].push(bj2); adj[bj2].push(bi2);
}
var finalComp = computeComp();
var keep = [], remap = new Int16Array(navNodes.length);
for (i = 0; i < navNodes.length; i++) remap[i] = -1;
for (i = 0; i < navNodes.length; i++) {
  if (finalComp.comp[i] === finalComp.bestRoot) { remap[i] = keep.length; keep.push(navNodes[i]); }
}
var nodesOut = [];
for (i = 0; i < keep.length; i++) {
  var kn = keep[i];
  nodesOut.push({ id: i, x: kn.x, y: kn.y, z: kn.z, cover: kn.cover, site: kn.site, name: kn.name });
}
var linksOut = [];
for (i = 0; i < rawLinks.length; i++) {
  var A2 = remap[rawLinks[i][0]], B2 = remap[rawLinks[i][1]];
  if (A2 >= 0 && B2 >= 0) { linksOut.push([A2, B2]); linksOut.push([B2, A2]); }
}

CS.MAP = {
  name: 'de_inferno',

  bounds: { min: { x: -32, y: -3.5, z: -30 }, max: { x: 32, y: 12, z: 30 } },

  solids: SOLIDS,
  decor: DECOR,

  spawns: SPAWNS,
  sites: SITES,
  buyzones: BUYZONES,

  nav: { nodes: nodesOut, links: linksOut },

  callouts: CALLOUTS,

  lights: { sun: { x: 0.45, y: 0.85, z: 0.3 }, ambient: 0.55 },
  sky: 0x1a1f2b
};

})(window.CS);
