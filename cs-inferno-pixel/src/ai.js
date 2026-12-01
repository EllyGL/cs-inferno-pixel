/* ==========================================================================
   src/ai.js — BOTS: enemy (T) and friendly (CT) bot AI for de_inferno_pixel
   Owned by: BOTS.  Contract: CONTRACT.md §8.

   Contract with game.js: AI only ever writes `actor.intent` +
   `actor.ai.aimError` (weapons.js adds that to spread).  It NEVER touches
   pos / vel / health / alive.

   Systems:
     - A* over CS.MAP.nav (adjacency built once, path cache + throttle),
       waypoint steering, local avoidance, blocked probe + jump, stuck repath
     - 100° FOV + LOS (CS.Collide.segmentClear + CS.Nades.sightBlocked) with
       staggered raycast budget, per-target memory, reaction/awareness,
       hearing (±35 m around gunshots) and flash blindness handling
     - smooth-turn aim with difficulty-scaled error, burst fire, strafing,
       crouch-hold, low-hp retreat, teammate line-of-fire check
     - T: site plan (+ occasional split), bomb carrier plants, escorts hold
       angles, bomb-drop pickup;  CT: 2 A / 1 B / 1 rotator (by index),
       contact rotation, retake + defuse, long-dry pushes
     - grenades (smoke/flash/molly/HE) with per-bot cooldown & round budget
     - CS.AI.init(difficulty) / reset() / update(dt) / debugInfo()
   ========================================================================== */
(function (CS) {
'use strict';
if (!CS) return;

/* ------------------------------ difficulty ------------------------------ */
var DIFFS = [null,
  { react: 0.55, aimBase: 0.100, turn: 4.0, memory: 2.5, burstMin: 3, burstMax: 5,
    spray: 0.34, nadeChance: 0.28, nadeCdMin: 14, nadeCdMax: 20, nadeMax: 1,
    rotDelay: 4.5, repath: 1.0, sight: 62, losMax: 2, aggr: 0.55 },
  { react: 0.32, aimBase: 0.055, turn: 6.5, memory: 4.0, burstMin: 3, burstMax: 6,
    spray: 0.16, nadeChance: 0.55, nadeCdMin: 10, nadeCdMax: 16, nadeMax: 2,
    rotDelay: 2.5, repath: 0.8, sight: 70, losMax: 3, aggr: 0.75 },
  { react: 0.18, aimBase: 0.028, turn: 9.5, memory: 6.0, burstMin: 4, burstMax: 7,
    spray: 0.05, nadeChance: 0.82, nadeCdMin: 8, nadeCdMax: 13, nadeMax: 2,
    rotDelay: 1.2, repath: 0.6, sight: 70, losMax: 3, aggr: 1.0 }
];
var HALF_FOV_COS = Math.cos(50 * Math.PI / 180); // 100° total horizontal FOV

/* -------------------------------- helpers ------------------------------- */
function fin(v, d) {
  return (typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity) ? v : d;
}
function cl(v, a, b) { return v < a ? a : (v > b ? b : v); }
function d2d(ax, az, bx, bz) { var dx = ax - bx, dz = az - bz; return Math.sqrt(dx * dx + dz * dz); }
function gtime() { return (CS.Game && fin(CS.Game.time, 0)) || 0; }
function logErr(where, e) {
  try {
    if (typeof console !== 'undefined' && console.error) console.error('[AI] ' + where, e && (e.stack || e));
  } catch (x) { /* ignore */ }
}

/* scratch objects (hot-path allocation control) */
var SC_A = { x: 0, y: 0, z: 0 }, SC_B = { x: 0, y: 0, z: 0 };
var SC_O = { x: 0, y: 0, z: 0 }, SC_D = { x: 0, y: 0, z: 0 };
var MOV = { x: 0, z: 0 };
var STEER = { x: 0, z: 0, arrived: false };
var PROBE_HIT = null;

/* ---------------------------------- nav --------------------------------- */
var NAV = {
  ref: null, nodes: null, adj: null, n: 0,
  g: null, f: null, came: null, stamp: null, closedAt: null, visit: 0, open: []
};

function buildNav() {
  var map = CS.MAP, nav = map && map.nav;
  if (!nav || !nav.nodes || !nav.nodes.length) {
    NAV.ref = null; NAV.nodes = null; NAV.adj = null; NAV.n = 0;
    return false;
  }
  if (NAV.ref === nav && NAV.nodes === nav.nodes && NAV.n === nav.nodes.length) return true;
  NAV.ref = nav; NAV.nodes = nav.nodes; NAV.n = nav.nodes.length;
  var n = NAV.n, i, k;
  var adj = NAV.adj = new Array(n);
  for (i = 0; i < n; i++) adj[i] = [];
  var links = nav.links || [];
  for (k = 0; k < links.length; k++) {
    var l = links[k];
    if (!l) continue;
    var a = (l[0] !== undefined) ? l[0] : l.a;
    var b = (l[1] !== undefined) ? l[1] : l.b;
    if (typeof a !== 'number' || typeof b !== 'number') continue;
    if (a < 0 || b < 0 || a >= n || b >= n || a === b) continue;
    if (adj[a].indexOf(b) < 0) adj[a].push(b);
    if (adj[b].indexOf(a) < 0) adj[b].push(a);
  }
  NAV.g = new Float32Array(n);
  NAV.f = new Float32Array(n);
  NAV.came = new Int32Array(n);
  NAV.stamp = new Int32Array(n);
  NAV.closedAt = new Int32Array(n);
  NAV.visit = 0;
  NAV.open.length = 0;
  return true;
}

function nearestNode(p) {
  var nodes = NAV.nodes;
  if (!nodes || !p) return -1;
  var best = -1, bd = Infinity;
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (!n) continue;
    var dx = fin(n.x, 0) - fin(p.x, 0);
    var dz = fin(n.z, 0) - fin(p.z, 0);
    var dy = fin(n.y, 0) - fin(p.y, 0);
    var d = dx * dx + dz * dz + dy * dy * 0.25;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

/* A* — reused typed arrays + visit stamps, so no per-call clearing. */
function astar(start, goal) {
  if (start < 0 || goal < 0) return null;
  if (start === goal) return [start];
  var nodes = NAV.nodes, n = NAV.n, adj = NAV.adj;
  if (!nodes || !adj || !n) return null;
  var open = NAV.open;
  open.length = 0;
  NAV.visit++;
  var visit = NAV.visit;
  var g = NAV.g, f = NAV.f, came = NAV.came, stamp = NAV.stamp, closedAt = NAV.closedAt;
  var gn = nodes[goal];
  var gx = fin(gn.x, 0), gy = fin(gn.y, 0), gz = fin(gn.z, 0);
  g[start] = 0;
  f[start] = d2d(fin(nodes[start].x, 0), fin(nodes[start].z, 0), gx, gz);
  stamp[start] = visit;
  came[start] = -1;
  open.push(start);
  var iter = 0;
  while (open.length && iter++ < 6000) {
    var bi = 0, bf = f[open[0]];
    for (var q = 1; q < open.length; q++) {
      var fq = f[open[q]];
      if (fq < bf) { bf = fq; bi = q; }
    }
    var cur = open[bi];
    open[bi] = open[open.length - 1];
    open.pop();
    if (cur === goal) {
      var path = [], c = cur, guard = 0;
      while (c !== -1 && guard++ < 512) { path.push(c); c = came[c]; }
      path.reverse();
      AI._stats.paths++;
      return path;
    }
    if (closedAt[cur] === visit) continue;
    closedAt[cur] = visit;
    var nb = adj[cur];
    if (!nb) continue;
    var cn = nodes[cur];
    var cx = fin(cn.x, 0), cy = fin(cn.y, 0), cz = fin(cn.z, 0);
    for (var j = 0; j < nb.length; j++) {
      var m = nb[j];
      if (closedAt[m] === visit) continue;
      var mn = nodes[m];
      if (!mn) continue;
      var dx = cx - fin(mn.x, 0), dz = cz - fin(mn.z, 0), dy = cy - fin(mn.y, 0);
      var ng = g[cur] + Math.sqrt(dx * dx + dz * dz + dy * dy);
      if (stamp[m] !== visit || ng < g[m]) {
        stamp[m] = visit;
        g[m] = ng;
        f[m] = ng + Math.sqrt(
          (fin(mn.x, 0) - gx) * (fin(mn.x, 0) - gx) +
          (fin(mn.z, 0) - gz) * (fin(mn.z, 0) - gz) +
          (fin(mn.y, 0) - gy) * (fin(mn.y, 0) - gy) * 0.25);
        came[m] = cur;
        open.push(m);
      }
    }
  }
  return null;
}

/* ---------------------------------- AI ---------------------------------- */
var AI = CS.AI = {
  difficulty: 2,
  _cfg: DIFFS[2],
  _inited: false,
  _frame: 0,
  _round: 0,
  _lastRoundNum: -999,
  _roundStart: 0,
  _planSite: 'A',
  _plantSite: null,
  _plantT: 0,
  _bomb: { planted: false, pos: null, site: null },
  _prevPlanted: false,
  _fallbackBombPos: null,
  _carrierPos: null,
  _contact: { t: -999, site: null, x: 0, z: 0 },
  _claims: {},
  _bots: [],
  _shots: {},
  _lastNade: -999,
  _stats: { paths: 0, los: 0, fires: 0, plants: 0, defuseTouches: 0, plantHoldTicks: 0, strafes: 0,
    carrierNear: 0, bombDrops: 0, carrierAlive: 0, carrierX: 0, carrierZ: 0, carrierMode: '-', carrierGoalDist: -1 },
  _scene: { tAlive: 0, ctAlive: 0, hasCarrier: false, pickupId: -1 },
  _errors: 0,

  init: function (d) {
    var dd = Math.floor(fin(d, 2));
    if (dd < 1) dd = 1;
    if (dd > 3) dd = 3;
    this.difficulty = dd;
    this._cfg = DIFFS[dd];
    this._inited = true;
    return dd;
  },

  reset: function () {
    try {
      var g = CS.Game;
      var t = gtime();
      this._lastRoundNum = (g && g.round) ? fin(g.round.num, 0) : 0;
      this._round = this._lastRoundNum;
      this._roundStart = t;
      this._contact = { t: t, site: null, x: 0, z: 0 };
      this._bomb = { planted: false, pos: null, site: null };
      this._prevPlanted = false;
      this._fallbackBombPos = null;
      this._carrierPos = null;
      this._shots = {};
      this._claims = {};
      this._lastNade = -999;
      this._stats = { paths: 0, los: 0, fires: 0, plants: 0, defuseTouches: 0, plantHoldTicks: 0, strafes: 0,
        carrierNear: 0, bombDrops: 0, carrierAlive: 0, carrierX: 0, carrierZ: 0, carrierMode: '-', carrierGoalDist: -1 };
      this._hadCarrier = false;
      this._errors = 0;
      this._planSite = Math.random() < 0.5 ? 'A' : 'B';
      this._plantSite = null;
      buildNav();
      var actors = (g && g.actors) || [];
      var tBots = [], ctBots = [];
      this._bots.length = 0;
      for (var i = 0; i < actors.length; i++) {
        var a = actors[i];
        if (!a || !a.isBot) continue;
        this._bots.push(a);
        if (a.team === 'T') tBots.push(a); else ctBots.push(a);
      }
      /* ------ T side roles ------ */
      var tAlive = 0;
      for (i = 0; i < tBots.length; i++) if (tBots[i].alive) tAlive++;
      for (i = 0; i < tBots.length; i++) {
        var tb = tBots[i];
        if (tb.alive === false) continue;
        initBot(tb);
        var ts = tb.ai;
        ts.site = this._planSite;
        ts.role = tb.hasBomb ? 'carrier' : 'escort';
        ts.holdSet = false;
      }
      var split = tAlive >= 3 && Math.random() < 0.30;
      if (split) {
        var other = this._planSite === 'A' ? 'B' : 'A';
        for (i = Math.max(0, tBots.length - 2); i < tBots.length; i++) {
          var lb = tBots[i];
          if (!lb || !lb.ai || lb.hasBomb) continue;
          lb.ai.site = other;
          lb.ai.role = 'lurk';
        }
      }
      /* ------ CT side roles: 2 A, 1 B, 1 rotator (by bot index) ------ */
      var nb = ctBots.length;
      for (i = 0; i < nb; i++) {
        var cb = ctBots[i];
        if (cb.alive === false) continue;
        initBot(cb);
        var cs2 = cb.ai;
        cs2.holdSet = false;
        if (nb >= 5) {
          cs2.role = i < 2 ? 'anchor' : (i < 4 ? 'anchor' : 'rotator');
          cs2.site = i < 2 ? 'A' : (i < 4 ? 'B' : 'MID');
        } else if (nb === 4) {
          /* 2 A / 2 B by index, the last B anchor doubles as the rotator
             (the human player is the 5th CT) — this keeps both sites covered. */
          if (i < 2) { cs2.role = 'anchor'; cs2.site = 'A'; }
          else if (i === 2) { cs2.role = 'anchor'; cs2.site = 'B'; }
          else { cs2.role = 'rotator'; cs2.site = 'B'; }
        } else if (nb === 3) {
          cs2.role = 'anchor'; cs2.site = i < 2 ? 'A' : 'B';
        } else if (nb === 2) {
          cs2.role = 'anchor'; cs2.site = i === 0 ? 'A' : 'B';
        } else if (nb === 1) {
          cs2.role = 'anchor'; cs2.site = 'A';
        }
      }
      this._syncDifficulty();
    } catch (e) {
      logErr('reset', e);
    }
  },

  update: function (dt) {
    try {
      var g = CS.Game;
      if (!g || !g.actors || !CS.MAP) return;
      var t = gtime();
      dt = fin(dt, 1 / 60);
      if (dt <= 0) dt = 1 / 60;
      if (dt > 0.1) dt = 0.1; /* don't explode after a tab-out */
      if (!this._inited) this.init(g.difficulty || 2);
      this._frame++;
      var rn = (g.round && g.round.num !== undefined) ? fin(g.round.num, 0) : 0;
      if (rn !== this._lastRoundNum) this.reset();
      this._syncDifficulty();
      if (!buildNav()) { /* still support maps that only have sites */ }
      this._ensureFireHook();
      this._readBomb();
      var phase = (g.round && g.round.phase) || 'live';
      this._trackShots(t);
      this._updateScene();
      var actors = g.actors, i, a;
      this._bots.length = 0;
      for (i = 0; i < actors.length; i++) {
        a = actors[i];
        if (a && a.isBot) this._bots.push(a);
      }
      for (i = 0; i < this._bots.length; i++) {
        a = this._bots[i];
        try {
          updateBot(a, t, dt, phase);
        } catch (e) {
          if (this._errors < 4) { this._errors++; logErr('bot#' + (a && a.id), e); }
          safeBot(a);
        }
        /* objective telemetry for headless verification */
        if (a && a.alive && a.ai && a.intent) {
          if (a.hasBomb && a.ai.wantUseNow) this._stats.plantHoldTicks++;
          if (a.team === 'CT' && this._bomb.planted && this._bomb.pos && a.intent.wantUse) {
            var bpx = this._bomb.pos.x - a.pos.x, bpz = this._bomb.pos.z - a.pos.z;
            if (bpx * bpx + bpz * bpz < 3.24) this._stats.defuseTouches++;
          }
        }
      }
      /* carrier telemetry */
      var car = null;
      for (i = 0; i < this._bots.length; i++) {
        a = this._bots[i];
        if (a && a.alive && a.hasBomb) { car = a; break; }
      }
      this._stats.carrierAlive = car ? 1 : 0;
      if (car && car.ai) {
        var csite = siteCenter(car.ai.site);
        this._stats.carrierX = Math.round(fin(car.pos.x, 0) * 10) / 10;
        this._stats.carrierZ = Math.round(fin(car.pos.z, 0) * 10) / 10;
        this._stats.carrierMode = car.ai.mode || '-';
        this._stats.carrierGoalDist = csite ? Math.round(d2d(car.pos.x, car.pos.z, fin(csite.x, 0), fin(csite.z, 0)) * 10) / 10 : -1;
        if (csite && d2d(car.pos.x, car.pos.z, fin(csite.x, 0), fin(csite.z, 0)) <= 8.5) this._stats.carrierNear++;
      }
      var had = this._hadCarrier;
      if (!this._bomb.planted && !car && had) this._stats.bombDrops++;
      this._hadCarrier = !!car && !this._bomb.planted;
    } catch (e) {
      logErr('update', e);
    }
  },

  debugInfo: function () {
    var out = { bots: 0, alive: 0, stats: null, difficulty: this.difficulty, nav: 0, states: [] };
    try {
      var g = CS.Game;
      var actors = (g && g.actors) || [];
      out.nav = NAV.nodes ? NAV.nodes.length : 0;
      out.stats = {
        paths: this._stats.paths,
        los: this._stats.los,
        fires: this._stats.fires,
        plants: this._stats.plants,
        defuseTouches: this._stats.defuseTouches,
        plantHoldTicks: this._stats.plantHoldTicks,
        carrierNear: this._stats.carrierNear,
        bombDrops: this._stats.bombDrops,
        carrierAlive: this._stats.carrierAlive,
        carrierX: this._stats.carrierX,
        carrierZ: this._stats.carrierZ,
        carrierMode: this._stats.carrierMode,
        carrierGoalDist: this._stats.carrierGoalDist,
        bombPlanted: !!this._bomb.planted,
        contactSite: this._contact.site || null
      };
      for (var i = 0; i < actors.length; i++) {
        var a = actors[i];
        if (!a || !a.isBot) continue;
        out.bots++;
        if (a.alive) out.alive++;
        var s = a.ai || {};
        out.states.push({
          id: fin(a.id, 0),
          team: a.team || '?',
          alive: !!a.alive,
          role: s.role || '-',
          site: s.site || '-',
          mode: s.mode || '-',
          target: (s.targetId === undefined ? null : s.targetId),
          los: !!s.hasLOS,
          aware: Math.round(fin(s.aware, 0) * 100) / 100,
          hp: fin(a.health, 0),
          x: Math.round(fin(a.pos && a.pos.x, 0) * 10) / 10,
          z: Math.round(fin(a.pos && a.pos.z, 0) * 10) / 10,
          gx: Math.round(fin(s.goalPos && s.goalPos.x, 0) * 10) / 10,
          gz: Math.round(fin(s.goalPos && s.goalPos.z, 0) * 10) / 10,
          path: s.path ? s.path.length : 0,
          pi: (s.pathI === undefined ? -1 : s.pathI),
          hold: (s.holdNode === undefined ? -1 : s.holdNode)
        });
      }
    } catch (e) {
      logErr('debugInfo', e);
    }
    return out;
  },

  /* optional hook game.js calls when a bot is flashed */
  onFlashed: function (a, intensity) {
    try {
      if (!a || !a.ai) return;
      var s = a.ai;
      s.flashReaction = gtime() + 0.35 + 0.55 * fin(intensity, 1);
      s.aware = 0;
      s.target = null;
      s.hasLOS = false;
      s.burstLeft = 0;
      s.burstPause = 0;
      s.sprayShots = 0;
    } catch (e) {
      logErr('onFlashed', e);
    }
  },

  /* ------------------------------ internals ----------------------------- */
  _syncDifficulty: function () {
    var d = (CS.Game && CS.Game.difficulty) ? Math.floor(fin(CS.Game.difficulty, 2)) : 0;
    if (!this._inited && d >= 1 && d <= 3) { this.init(d); return; }
    /* game.js may set difficulty before init(); adopt only if not explicitly set */
    if (!this._explicit && d >= 1 && d <= 3 && d !== this.difficulty) {
      this.difficulty = d;
      this._cfg = DIFFS[d];
    }
  },

  _ensureFireHook: function () {
    var g = CS.Game;
    if (!g || g.__aiFireHook) return;
    if (typeof g.onWeaponFired !== 'function') return;
    var orig = g.onWeaponFired;
    g.onWeaponFired = function (actor) {
      try { onShotHeard(actor, gtime()); } catch (e) { /* hearing is best-effort */ }
      return orig.apply(this, arguments);
    };
    g.__aiFireHook = true;
  },

  _trackShots: function (t) {
    var g = CS.Game, actors = g.actors;
    var shots = this._shots;
    for (var i = 0; i < actors.length; i++) {
      var a = actors[i];
      if (!a) continue;
      var w = a.weapon;
      var idx = w ? fin(w.shotIndex, -1) : -1;
      var lst = fin(a.lastShotTime, fin(a.lastFireTime, NaN));
      var prev = shots[a.id];
      if (!prev) { shots[a.id] = { idx: idx, lst: lst }; continue; }
      var fired = false;
      if (idx >= 0 && prev.idx >= 0 && idx !== prev.idx) fired = true;
      if (lst === lst && prev.lst === prev.lst && lst !== prev.lst) fired = true;
      if (fired) onShotHeard(a, t);
      prev.idx = idx;
      prev.lst = lst;
    }
  },

  _readBomb: function () {
    var g = CS.Game;
    if (!g) return;
    var r = g.round || {};
    var bomb = this._bomb;
    var info = null;
    if (typeof g.bombInfo === 'function') {
      try { info = g.bombInfo(); } catch (e) { info = null; }
    }
    var pb = r.bombPlanted;
    var planted = !!(pb || (info && (info.planted || info.armed)));
    var pos = null;
    if (info) pos = info.pos || info.position || null;
    if (!pos && planted) pos = r.bombPos || g.bombPos || this._fallbackBombPos || null;
    var carrierPos = null;
    var actors = g.actors || [];
    for (var i = 0; i < actors.length; i++) {
      var a = actors[i];
      if (a && a.alive && a.hasBomb && a.pos) carrierPos = { x: a.pos.x, y: a.pos.y, z: a.pos.z };
    }
    if (carrierPos) this._carrierPos = carrierPos;
    if (planted && !this._prevPlanted) {
      this._plantT = gtime();
      this._stats.plants++;
      if (carrierPos) this._fallbackBombPos = { x: carrierPos.x, y: carrierPos.y, z: carrierPos.z };
      var sk = (typeof pb === 'string' && (pb === 'A' || pb === 'B')) ? pb : (r.bombSite || null);
      if (!sk) {
        var q = pos || this._carrierPos;
        if (q) sk = nearestSiteTo(q.x, q.z);
      }
      this._plantSite = sk || this._plantSite || this._planSite;
      if (!pos) pos = this._fallbackBombPos;
    }
    if (!planted) this._fallbackBombPos = null;
    this._prevPlanted = planted;
    bomb.planted = planted;
    bomb.pos = pos;
    bomb.site = this._plantSite;
  },

  _updateScene: function () {
    var g = CS.Game, actors = g.actors || [];
    var sc = this._scene;
    sc.tAlive = 0; sc.ctAlive = 0; sc.hasCarrier = false; sc.pickupId = -1;
    var i, a;
    for (i = 0; i < actors.length; i++) {
      a = actors[i];
      if (!a || !a.alive) continue;
      if (a.team === 'T') { sc.tAlive++; if (a.hasBomb) sc.hasCarrier = true; }
      else if (a.team === 'CT') sc.ctAlive++;
    }
    var cp = this._carrierPos;
    if (!sc.hasCarrier && cp && !this._bomb.planted) {
      var bestD = Infinity;
      for (i = 0; i < actors.length; i++) {
        a = actors[i];
        if (!a || !a.alive || a.team !== 'T' || !a.isBot || !a.pos) continue;
        var dd = d2d(a.pos.x, a.pos.z, cp.x, cp.z);
        if (dd < bestD) { bestD = dd; sc.pickupId = a.id; }
      }
    }
  }
};
AI._explicit = false;

/* ============================ per-bot state ============================= */
function initBot(b) {
  if (!b) return;
  b.intent = b.intent || {};
  var s = b.ai = b.ai || {};
  var t = gtime();
  var cfg = AI._cfg;
  s.role = (b.team === 'T') ? 'escort' : 'anchor';
  s.site = (b.team === 'T') ? (AI._planSite || 'A') : 'A';
  s.mode = 'goto';
  s.goalKey = '';
  s.goalPos = s.goalPos || { x: 0, y: 0, z: 0 };
  s.arriveR = 1.0;
  s.path = null;
  s.pathI = 0;
  s.pathT = -999;
  s.forceRepath = true;
  s.mem = {};
  s.memCleanT = 0;
  s.target = null;
  s.hasLOS = false;
  s.targetId = null;
  s.targetKey = -1;
  s.aware = 0;
  s.acquireT = 0;
  s.aimHigh = false;
  s.curYaw = fin(b.yaw, 0);
  s.curPitch = fin(b.pitch, 0);
  s.desYaw = s.curYaw;
  s.desPitch = s.curPitch;
  s.aimError = cfg.aimBase;
  s.errT = -999;
  s.errYaw = 0;
  s.errPitch = 0;
  s.curErr = 0;
  s.burstLeft = 0;
  s.burstPause = 0;
  s.sprayShots = 0;
  s.nextTap = 0;
  s.lastFire = -999;
  s.sniperReadyT = 0;
  s.strafe = Math.random() < 0.5 ? 1 : -1;
  s.strafeT = 0;
  s.losBudget = cfg.losMax;
  s.nadeCd = t + CS.rand(3, 8);
  s.nadeCount = 0;
  s.nadePending = null;
  s.nadeArm = 0;
  s.nadePrev = 0;
  s.nadeTarget = s.nadeTarget || { x: 0, y: 0, z: 0 };
  s.blindNow = false;
  s.flashReaction = 0;
  s.retreating = false;
  s.retreatT = -999;
  s.retreatCooldown = -999;
  s.jumpUntil = -999;
  s.stuckCount = 0;
  s.stuckX = b.pos ? b.pos.x : 0;
  s.stuckZ = b.pos ? b.pos.z : 0;
  s.stuckCheckT = t;
  s.lastBlockT = -999;
  s.probeNextT = t + Math.random() * 0.2;
  s.wasMoving = false;
  s.holdSet = false;
  s.holdSite = null;
  s.holdNode = -1;
  s.holdYaw = fin(b.yaw, 0);
  s.holdCrouch = false;
  s.holdCrouchRe = 0;
  s.crouchWant = false;
  s.crouchRe = 0;
  s.jiggleT = 0;
  s.jiggleDir = 1;
  s.jiggleUntil = -999;
  s.heardT = -999;
  s.heardX = undefined;
  s.heardY = undefined;
  s.heardZ = undefined;
  s.lastKnownX = undefined;
  s.lastKnownY = undefined;
  s.lastKnownZ = undefined;
  s.slotReqT = -999;
  s.rotating = false;
  s.rotateSite = null;
  s.investigateT = -999;
  s.spawnX = b.pos ? b.pos.x : 0;
  s.spawnY = b.pos ? b.pos.y : 0;
  s.spawnZ = b.pos ? b.pos.z : 0;
  s.spawnNode = -1;
  if (NAV.nodes && b.pos) s.spawnNode = nearestNode(b.pos);
}

function safeBot(a) {
  try {
    var it = a && a.intent;
    if (!it) return;
    it.moveX = 0; it.moveZ = 0; it.wantFire = false; it.wantReload = false;
    it.wantJump = false; it.wantCrouch = false; it.wantWalk = false;
    it.wantUse = false; it.wantGrenade = null; it.grenadeUnderhand = false;
    it.wantSlot = null; it.targetId = null;
  } catch (e) { /* never throw */ }
}

/* ============================ main per-bot tick ========================= */
function updateBot(a, t, dt, phase) {
  if (!a || !a.pos) return;
  if (!a.ai) initBot(a);
  var s = a.ai;
  var it = a.intent = a.intent || {};
  /* Whatever happens, write a full, finite intent each frame. */
  it.moveX = 0; it.moveZ = 0;
  it.wantFire = false; it.wantReload = false;
  it.wantJump = false; it.wantCrouch = false; it.wantWalk = false;
  it.wantUse = false; it.wantGrenade = null; it.grenadeUnderhand = false;
  it.targetId = null; it.wantSlot = null;
  it.aimYaw = fin(a.yaw, 0);
  it.aimPitch = fin(a.pitch, 0);
  if (!a.alive) return;
  var B = AI._cfg;
  s.losBudget = B.losMax;

  if (phase === 'freeze') { freezeBot(a, s, t, dt); sanitizeIntent(a, it); return; }
  if (phase !== 'live') {
    /* round end / over: stand down, look around */
    aimAt(a, s, t, dt, a.pos.x + Math.sin(fin(a.yaw, 0)) * 8, a.pos.y + fin(a.eyeHeight, 1.62), a.pos.z + Math.cos(fin(a.yaw, 0)) * 8, 0.5);
    sanitizeIntent(a, it);
    return;
  }

  checkStuck(a, s, t, dt);
  s.wantUseNow = false;
  s.blindNow = (fin(a.flashUntil, 0) > t) && (fin(a.flashStrength, 0) > 0.12);
  if (t - s.lastFire > 0.2) s.sprayShots = Math.max(0, s.sprayShots - dt * 9);

  perceive(a, s, t, dt);
  decide(a, s, t, dt);
  aimUpdate(a, s, t, dt);
  movement(a, s, t, dt);
  if (!s.blindNow) combat(a, s, t, dt);
  passiveReload(a, s, t);
  if (!s.blindNow) grenadeLogic(a, s, t, dt);
  roundStartWeapon(a, s, t);
  if (it.wantFire) AI._stats.fires++;
  sanitizeIntent(a, it);
  s.wasMoving = Math.sqrt(it.moveX * it.moveX + it.moveZ * it.moveZ) > 0.35;
  s.stuckX = a.pos.x; s.stuckZ = a.pos.z;
}

function sanitizeIntent(a, it) {
  it.moveX = fin(it.moveX, 0);
  it.moveZ = fin(it.moveZ, 0);
  var ml = Math.sqrt(it.moveX * it.moveX + it.moveZ * it.moveZ);
  if (ml > 1) { it.moveX /= ml; it.moveZ /= ml; }
  it.aimYaw = CS.angWrap(fin(it.aimYaw, fin(a.yaw, 0)));
  it.aimPitch = cl(fin(it.aimPitch, fin(a.pitch, 0)), -1.45, 1.45);
  it.wantFire = !!it.wantFire;
  it.wantReload = !!it.wantReload;
  it.wantJump = !!it.wantJump;
  it.wantCrouch = !!it.wantCrouch;
  it.wantWalk = !!it.wantWalk;
  it.wantUse = !!it.wantUse;
  it.targetId = (typeof it.targetId === 'number' && it.targetId === it.targetId) ? it.targetId : null;
  if (!a.ai) a.ai = {};
  a.ai.aimError = cl(fin(a.ai.aimError, 0), 0, 2);
}

/* ----------------------------- freeze period ---------------------------- */
function freezeBot(a, s, t, dt) {
  var it = a.intent;
  var eyeY = a.pos.y + fin(a.eyeHeight, 1.62);
  var yaw = s.curYaw;
  var gp = s.goalPos;
  if (s.site) {
    var c = siteCenter(s.site);
    if (c) yaw = Math.atan2(c.x - a.pos.x, c.z - a.pos.z);
    else if (gp && d2d(gp.x, gp.z, a.pos.x, a.pos.z) > 0.5) yaw = Math.atan2(gp.x - a.pos.x, gp.z - a.pos.z);
  } else if (gp && d2d(gp.x, gp.z, a.pos.x, a.pos.z) > 0.5) {
    yaw = Math.atan2(gp.x - a.pos.x, gp.z - a.pos.z);
  }
  aimAt(a, s, t, dt, a.pos.x + Math.sin(yaw) * 9, eyeY, a.pos.z + Math.cos(yaw) * 9, 0.4);
  it.wantWalk = true;
  var w = a.weapon;
  if (w && w.def && fin(w.def.mag, 0) > 0 && w.ammo < w.def.mag && fin(w.reserve, 0) > 0 && !(w.reloading > 0)) it.wantReload = true;
  roundStartWeapon(a, s, t);
}

/* ------------------------------ stuck state ------------------------------ */
function checkStuck(a, s, t, dt) {
  if (t < s.stuckCheckT) return;
  var md = d2d(a.pos.x, a.pos.z, s.stuckX, s.stuckZ);
  if (s.wasMoving && md < 0.15) {
    s.forceRepath = true;
    s.pathT = -999;
    s.stuckCount++;
    if (s.stuckCount >= 2) {
      s.jumpUntil = t + 0.18;
      s.stuckCount = 0;
      if (s.path && s.pathI < s.path.length - 1) s.pathI++;
    }
    s.lastBlockT = t;
  } else if (s.stuckCount > 0) {
    s.stuckCount--;
  }
  s.stuckCheckT = t + 0.55;
}

/* ------------------------------ perception ------------------------------ */
function memOf(s, id) {
  var m = s.mem[id];
  if (!m) {
    m = s.mem[id] = {
      visT: -999, chk: -999, aware: 0,
      sx: 0, sy: 0, sz: 0,
      heardT: -999, hx: 0, hy: 0, hz: 0, inFov: false, dist: 999
    };
  }
  return m;
}

function losClear(ax, ay, az, bx, by, bz) {
  SC_A.x = ax; SC_A.y = ay; SC_A.z = az;
  SC_B.x = bx; SC_B.y = by; SC_B.z = bz;
  try {
    if (CS.Collide && CS.Collide.segmentClear && !CS.Collide.segmentClear(SC_A, SC_B)) return false;
    if (CS.Nades && CS.Nades.sightBlocked && CS.Nades.sightBlocked(SC_A, SC_B)) return false;
  } catch (e) {
    return true; /* collision system unavailable: do not freeze the bots */
  }
  return true;
}

function noteContact(x, z, t) {
  if (!AI._contact) return;
  AI._contact.t = t;
  AI._contact.x = x;
  AI._contact.z = z;
  var sk = nearestSiteTo(x, z);
  if (sk) {
    var c = siteCenter(sk);
    if (!c || d2d(x, z, fin(c.x, 0), fin(c.z, 0)) > 22) sk = null; /* too far: just noise */
  }
  AI._contact.site = sk;
}

function onShotHeard(shooter, t) {
  var g = CS.Game;
  if (!g || !g.actors || !shooter || !shooter.pos) return;
  var actors = g.actors;
  var sx = shooter.pos.x, sy = shooter.pos.y, sz = shooter.pos.z;
  for (var i = 0; i < actors.length; i++) {
    var b = actors[i];
    if (!b || !b.isBot || !b.alive || !b.pos) continue;
    if (b.team === shooter.team) continue;
    var dd = d2d(b.pos.x, b.pos.z, sx, sz);
    if (dd > 35) continue;
    var s = b.ai;
    if (!s || !s.mem) continue;
    if (b.team === 'CT') noteContact(sx, sz, t);
    var m = memOf(s, shooter.id);
    if (t - m.visT < 0.25) continue; /* already seen, nothing to learn */
    m.heardT = t;
    m.hx = sx; m.hy = sy + 1.2; m.hz = sz;
    m.aware = Math.max(m.aware, dd < 12 ? 0.85 : (dd < 22 ? 0.6 : 0.4));
    s.heardT = t;
    s.heardX = sx; s.heardY = sy + 1.2; s.heardZ = sz;
  }
}

function perceive(a, s, t, dt) {
  var g = CS.Game;
  if (!g || !g.actors) {
    s.target = null; s.hasLOS = false; s.targetId = null; s.aware = 0;
    return;
  }
  var B = AI._cfg;
  var actors = g.actors, n = actors.length;
  if (!n) { s.target = null; s.hasLOS = false; s.targetId = null; s.aware = 0; return; }
  var eyeX = a.pos.x, eyeY = a.pos.y + fin(a.eyeHeight, 1.62), eyeZ = a.pos.z;
  var fx = Math.sin(s.curYaw), fz = Math.cos(s.curYaw);
  var bestVis = null, bestVisD = Infinity, bestVisMem = null;
  var bestKnown = null, bestKnownD = Infinity, bestKnownMem = null;
  var bkx = 0, bky = 0, bkz = 0;
  var off = (AI._frame + fin(a.id, 0)) % n;
  var k;
  for (k = 0; k < n; k++) {
    var e = actors[(k + off) % n];
    if (!e || e === a || !e.alive || !e.pos || e.team === a.team) continue;
    var dx = e.pos.x - a.pos.x, dz = e.pos.z - a.pos.z;
    var dist2 = dx * dx + dz * dz;
    if (dist2 > B.sight * B.sight) continue;
    var d = Math.sqrt(dist2) || 0.001;
    var inFov = (fx * dx + fz * dz) / d >= HALF_FOV_COS;
    var chestY = e.pos.y + (e.crouching ? 0.90 : 1.28);
    var m = memOf(s, e.id);
    m.dist = d;
    m.inFov = inFov;
    if (inFov && s.losBudget > 0 && (t - m.chk) > 0.10) {
      m.chk = t;
      s.losBudget--;
      AI._stats.los++;
      if (losClear(eyeX, eyeY, eyeZ, e.pos.x, chestY, e.pos.z)) {
        if (t - m.visT > 1.4) m.aware = 0; /* fresh acquire */
        m.visT = t;
        m.sx = e.pos.x; m.sy = chestY; m.sz = e.pos.z;
      }
    }
    var visible = inFov && (t - m.visT) < 0.20;
    if (visible) {
      m.aware = Math.min(1, m.aware + dt / Math.max(0.05, B.react));
      m.sx = e.pos.x; m.sy = chestY; m.sz = e.pos.z;
      if (d < bestVisD) { bestVisD = d; bestVis = e; bestVisMem = m; }
      if (a.team === 'CT') noteContact(m.sx, m.sz, t);
    } else {
      var since = t - m.visT;
      if (since < B.memory) m.aware = Math.max(0, m.aware - dt * 1.0);
      else m.aware = Math.max(0, m.aware - dt * 2.2);
      if (since >= 0 && since <= B.memory) {
        if (d < bestKnownD) {
          bestKnownD = d; bestKnown = e; bestKnownMem = m;
          bkx = m.sx; bky = m.sy; bkz = m.sz;
        }
      } else if (t - m.heardT < 3.5) {
        if (d < bestKnownD) {
          bestKnownD = d; bestKnown = e; bestKnownMem = m;
          bkx = m.hx; bky = m.hy; bkz = m.hz;
        }
      }
    }
  }
  if (bestVis) {
    s.target = bestVis; s.hasLOS = true;
    s.aware = bestVisMem ? bestVisMem.aware : 0;
    s.targetId = bestVis.id;
    s.lastKnownX = bestVisMem.sx; s.lastKnownY = bestVisMem.sy; s.lastKnownZ = bestVisMem.sz;
    if (s.targetKey !== bestVis.id) {
      s.targetKey = bestVis.id;
      s.aimHigh = Math.random() < 0.35;
      s.acquireT = t;
    }
  } else if (bestKnown && bestKnownMem && bestKnownMem.aware > 0.10) {
    s.target = bestKnown; s.hasLOS = false;
    s.aware = bestKnownMem.aware;
    s.targetId = bestKnown.id;
    s.lastKnownX = bkx; s.lastKnownY = bky; s.lastKnownZ = bkz;
    if (s.targetKey !== bestKnown.id) { s.targetKey = bestKnown.id; s.acquireT = t; }
  } else {
    s.target = null; s.hasLOS = false; s.targetId = null; s.aware = 0; s.targetKey = -1;
  }
  if (t > s.memCleanT) {
    s.memCleanT = t + 4;
    for (var id in s.mem) {
      if (!s.mem.hasOwnProperty(id)) continue;
      var mm = s.mem[id];
      if (t - mm.visT > B.memory + 6 && t - mm.heardT > 6) delete s.mem[id];
    }
  }
}

/* --------------------------------- aim --------------------------------- */
function aimAt(a, s, t, dt, wx, wy, wz, errScale) {
  var B = AI._cfg;
  var eyeY = a.pos.y + fin(a.eyeHeight, 1.62);
  var dx = wx - a.pos.x, dy = wy - eyeY, dz = wz - a.pos.z;
  var h = Math.sqrt(dx * dx + dz * dz) || 0.001;
  var desYaw = Math.atan2(dx, dz);
  var desPitch = Math.atan2(dy, h);
  var scale = fin(errScale, 1);
  var tgt = s.target;
  if (tgt && s.hasLOS) {
    scale *= 1 + h / 45;
    var tvx = tgt.vel ? fin(tgt.vel.x, 0) : 0;
    var tvz = tgt.vel ? fin(tgt.vel.z, 0) : 0;
    var tv = Math.sqrt(tvx * tvx + tvz * tvz);
    if (tv > 2) scale *= 1.25;
    if (tgt.crouching) scale *= 0.85;
  }
  var mvx = a.vel ? fin(a.vel.x, 0) : 0;
  var mvz = a.vel ? fin(a.vel.z, 0) : 0;
  var mv = Math.sqrt(mvx * mvx + mvz * mvz);
  if (mv > 1.5) scale *= 1.35;
  if (a.crouching) scale *= 0.80;
  if (s.sprayShots > 0) scale *= 1 + Math.min(s.sprayShots, 10) * B.spray * 0.12;
  var err = B.aimBase * scale;
  if (err > 1.2) err = 1.2;
  if (t > s.errT) {
    s.errT = t + 0.16 + Math.random() * 0.34;
    var ang = Math.random() * Math.PI * 2;
    var mag = Math.random() * err;
    s.errYaw = Math.cos(ang) * mag;
    s.errPitch = Math.sin(ang) * mag * 0.55;
  }
  var wantYaw = desYaw + s.errYaw;
  var wantPitch = desPitch + s.errPitch;
  var turn = B.turn;
  var maxStep = turn * dt;
  var dyaw = CS.angWrap(wantYaw - s.curYaw);
  if (Math.abs(dyaw) > maxStep) s.curYaw += (dyaw > 0 ? 1 : -1) * maxStep;
  else s.curYaw = wantYaw;
  var dp = wantPitch - s.curPitch;
  var maxStep2 = maxStep * 0.8;
  if (Math.abs(dp) > maxStep2) s.curPitch += (dp > 0 ? 1 : -1) * maxStep2;
  else s.curPitch = wantPitch;
  s.curYaw = CS.angWrap(s.curYaw);
  s.curPitch = cl(s.curPitch, -1.45, 1.45);
  s.desYaw = desYaw;
  s.desPitch = desPitch;
  s.curErr = err;
  a.intent.aimYaw = s.curYaw;
  a.intent.aimPitch = s.curPitch;
  s.aimError = err;
}

function aimUpdate(a, s, t, dt) {
  var eyeY = a.pos.y + fin(a.eyeHeight, 1.62);
  var tgt = s.target;
  if (s.blindNow) {
    /* flashed: spray at the last known spot with a huge error */
    var lx = fin(s.lastKnownX, a.pos.x);
    var ly = fin(s.lastKnownY, eyeY);
    var lz = fin(s.lastKnownZ, a.pos.z + 1);
    if (d2d(a.pos.x, a.pos.z, lx, lz) < 0.2) {
      lx = a.pos.x + Math.sin(s.curYaw) * 6;
      lz = a.pos.z + Math.cos(s.curYaw) * 6;
    }
    aimAt(a, s, t, dt, lx, ly, lz, 6.0);
    return;
  }
  if (tgt && tgt.alive) {
    var px, py, pz;
    if (s.hasLOS) {
      px = tgt.pos.x;
      pz = tgt.pos.z;
      py = tgt.pos.y + (tgt.crouching ? 0.90 : (s.aimHigh ? 1.50 : 1.28));
    } else {
      px = fin(s.lastKnownX, a.pos.x);
      py = fin(s.lastKnownY, eyeY);
      pz = fin(s.lastKnownZ, a.pos.z);
    }
    aimAt(a, s, t, dt, px, py, pz, s.hasLOS ? 1.0 : 2.2);
    a.intent.targetId = tgt.id;
    return;
  }
  if (s.wantUseNow) {
    aimAt(a, s, t, dt, s.goalPos.x, s.goalPos.y + 0.25, s.goalPos.z, 0.6);
    return;
  }
  var yaw = s.curYaw;
  if (t - s.heardT < 1.4 && s.heardX !== undefined) {
    yaw = Math.atan2(s.heardX - a.pos.x, s.heardZ - a.pos.z);
  } else if (s.mode === 'hold' || s.mode === 'retake' || s.mode === 'defuse' || s.mode === 'pickup') {
    yaw = s.holdYaw;
  } else {
    var gp = s.goalPos;
    var ddx = gp.x - a.pos.x, ddz = gp.z - a.pos.z;
    if (ddx * ddx + ddz * ddz > 0.25) yaw = Math.atan2(ddx, ddz);
  }
  aimAt(a, s, t, dt, a.pos.x + Math.sin(yaw) * 10, eyeY, a.pos.z + Math.cos(yaw) * 10, 0.45);
}

/* ----------------------------- site helpers ----------------------------- */
function siteCenter(key) {
  var sites = CS.MAP && CS.MAP.sites;
  if (sites && key && sites[key] && sites[key].center) return sites[key].center;
  if (key === 'MID' || key === null || key === undefined) return midPoint();
  return null;
}

function midPoint() {
  var map = CS.MAP;
  if (map && map.callouts) {
    for (var i = 0; i < map.callouts.length; i++) {
      var c = map.callouts[i];
      if (c && /mid/i.test(c.name || '')) return { x: fin(c.x, 0), y: 0, z: fin(c.z, 0) };
    }
  }
  if (map && map.bounds) {
    var b = map.bounds;
    return { x: (fin(b.min.x, -10) + fin(b.max.x, 10)) / 2, y: 0, z: (fin(b.min.z, -10) + fin(b.max.z, 10)) / 2 };
  }
  return { x: 0, y: 0, z: 0 };
}

function nearestSiteTo(x, z) {
  var sites = CS.MAP && CS.MAP.sites;
  if (!sites) return null;
  var best = null, bd = Infinity;
  for (var k in sites) {
    if (!sites.hasOwnProperty(k)) continue;
    var c = sites[k] && sites[k].center;
    if (!c) continue;
    var d = d2d(x, z, fin(c.x, 0), fin(c.z, 0));
    if (d < bd) { bd = d; best = k; }
  }
  return best;
}

function setGoal(s, x, y, z, key, arriveR) {
  if (s.goalKey !== key) { s.goalKey = key; s.forceRepath = true; s.path = null; s.pathI = 0; }
  s.goalPos.x = fin(x, s.goalPos.x);
  s.goalPos.y = fin(y, 0);
  s.goalPos.z = fin(z, s.goalPos.z);
  s.arriveR = fin(arriveR, 1.0);
}

function holdPos(s) {
  if (s.holdNode >= 0 && NAV.nodes && NAV.nodes[s.holdNode]) return NAV.nodes[s.holdNode];
  var c = siteCenter(s.holdSite);
  return c || { x: 0, y: 0, z: 0 };
}

function chooseHoldNode(a, siteKey) {
  var nodes = NAV.nodes;
  var c = siteCenter(siteKey);
  if (!nodes || !c) return null;
  var best = null, bestScore = Infinity, i;
  for (i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (!n) continue;
    var d = d2d(fin(n.x, 0), fin(n.z, 0), c.x, c.z);
    if (d < 2 || d > 14) continue;
    var claim = AI._claims[n.id];
    if (claim && claim !== a.id) continue;
    var score = d + (n.cover ? -5 : 0) + Math.random() * 2;
    if (n.site && n.site === siteKey) score -= 1.5;
    if (score < bestScore) { bestScore = score; best = n; }
  }
  if (best) AI._claims[best.id] = a.id;
  return best;
}

function chooseHoldYaw(node, team) {
  var map = CS.MAP;
  var eTeam = team === 'T' ? 'CT' : 'T';
  var sp = map && map.spawns && map.spawns[eTeam] && map.spawns[eTeam][0];
  var x = fin(node.x, 0), z = fin(node.z, 0);
  if (sp) {
    var dx = fin(sp.x, 0) - x, dz = fin(sp.z, 0) - z;
    if (dx * dx + dz * dz > 1) return Math.atan2(dx, dz);
  }
  var c = siteCenter(node.site);
  if (c) return Math.atan2(c.x - x, c.z - z);
  return 0;
}

function setHold(a, s, siteKey, t) {
  s.holdSet = true;
  s.holdSite = siteKey;
  var node = chooseHoldNode(a, siteKey);
  if (node) {
    s.holdNode = node.id;
    s.holdYaw = chooseHoldYaw(node, a.team);
  } else {
    s.holdNode = -1;
    var c = siteCenter(siteKey);
    s.holdYaw = c ? Math.atan2(c.x - a.pos.x, c.z - a.pos.z) : fin(a.yaw, 0);
  }
}

function chooseCoverNode(a, tgt) {
  var nodes = NAV.nodes;
  if (!nodes || !tgt || !tgt.pos) return null;
  var best = null, bestScore = -Infinity;
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (!n) continue;
    var db = d2d(a.pos.x, a.pos.z, fin(n.x, 0), fin(n.z, 0));
    if (db < 2 || db > 24) continue;
    var dtar = d2d(tgt.pos.x, tgt.pos.z, fin(n.x, 0), fin(n.z, 0));
    if (dtar < 9) continue;
    var score = (n.cover ? 8 : 0) + dtar * 0.35 - db * 0.25 + Math.random() * 2;
    if (score > bestScore) { bestScore = score; best = n; }
  }
  return best;
}

/* ------------------------------- decisions ------------------------------ */
function decide(a, s, t, dt) {
  var isT = a.team === 'T';
  var bomb = AI._bomb;
  var phase = (CS.Game && CS.Game.round && CS.Game.round.phase) || 'live';
  if (phase !== 'live') { s.mode = 'hold'; return; }
  var tgt = s.target;
  var vis = !!(tgt && tgt.alive && s.hasLOS);

  /* -------- retreat (low HP, under fire) -------- */
  if (s.retreating && t > s.retreatT + 3.5) s.retreating = false;
  if (!s.retreating && a.health < 25 && vis && !(isT && a.hasBomb) &&
      t > s.retreatCooldown && d2d(a.pos.x, a.pos.z, tgt.pos.x, tgt.pos.z) < 28) {
    var cov = chooseCoverNode(a, tgt);
    if (cov) {
      s.retreating = true;
      s.retreatT = t;
      s.retreatCooldown = t + 9;
      setGoal(s, cov.x, fin(cov.y, 0), cov.z, 'cover:' + cov.id, 0.9);
    }
  }
  if (s.retreating) {
    s.mode = 'retreat';
    return;
  }

  /* -------- flashed -------- */
  if (s.blindNow) {
    s.mode = 'blind';
    return;
  }

  if (isT) {
    decideT(a, s, t, dt);
  } else {
    decideCT(a, s, t, dt);
  }
}

function decideT(a, s, t, dt) {
  var bomb = AI._bomb;
  var siteKey = s.site || AI._planSite || 'A';
  var sites = CS.MAP && CS.MAP.sites;
  var site = sites && sites[siteKey];
  var sc = AI._scene;

  /* post-plant: defend the site */
  if (bomb.planted) {
    var ps = AI._plantSite || bomb.site || siteKey;
    s.site = ps;
    if (!s.holdSet || s.holdSite !== ps) setHold(a, s, ps, t);
    var hp = holdPos(s);
    setGoal(s, hp.x, fin(hp.y, 0), hp.z, 'hold:' + ps + ':' + s.holdNode, 0.9);
    s.mode = 'hold';
    return;
  }

  /* bomb dropped: nearest T runs to pick it up */
  if (!sc.hasCarrier && sc.pickupId === a.id && AI._carrierPos) {
    var cp = AI._carrierPos;
    setGoal(s, cp.x, fin(cp.y, 0), cp.z, 'pickup', 0.9);
    s.mode = 'pickup';
    return;
  }

  var center = site ? site.center : siteCenter(siteKey);
  if (!center) { s.mode = 'hold'; return; }

  if (a.hasBomb) {
    s.role = 'carrier';
    var pr = fin(site && site.plantRadius, 4.5);
    var dpl = d2d(a.pos.x, a.pos.z, fin(center.x, 0), fin(center.z, 0));
    if (dpl <= pr - 0.35) {
      s.mode = 'plant';
      s.wantUseNow = true;
      setGoal(s, center.x, fin(center.y, 0), center.z, 'plant:' + siteKey, 0.5);
      a.intent.wantUse = true;
      return;
    }
    s.mode = 'goto-plant';
    setGoal(s, center.x, fin(center.y, 0), center.z, 'plant:' + siteKey, Math.max(1.0, pr - 0.4));
    return;
  }

  /* escorts / lurkers: take site, then hold an angle */
  var dsite = d2d(a.pos.x, a.pos.z, fin(center.x, 0), fin(center.z, 0));
  if (dsite > 10) {
    s.mode = 'goto';
    setGoal(s, center.x, fin(center.y, 0), center.z, 'site:' + siteKey, 2.0);
    return;
  }
  if (!s.holdSet || s.holdSite !== siteKey) setHold(a, s, siteKey, t);
  var hpn = holdPos(s);
  setGoal(s, hpn.x, fin(hpn.y, 0), hpn.z, 'hold:' + siteKey + ':' + s.holdNode, 0.9);
  s.mode = 'hold';
}

function decideCT(a, s, t, dt) {
  var bomb = AI._bomb;
  var B = AI._cfg;
  var sites = CS.MAP && CS.MAP.sites;
  var mySite = s.site || 'A';

  /* retake / defuse */
  if (bomb.planted) {
    var bpos = bomb.pos;
    if (!bpos) {
      var sk = AI._plantSite || bomb.site || mySite;
      var st = siteCenter(sk);
      bpos = st;
    }
    if (bpos) {
      var dd = d2d(a.pos.x, a.pos.z, fin(bpos.x, 0), fin(bpos.z, 0));
      if (dd <= 1.2) {
        s.mode = 'defuse';
        s.wantUseNow = true;
        s.holdYaw = s.curYaw;
        setGoal(s, bpos.x, fin(bpos.y, 0), bpos.z, 'defuse', 1.0);
        a.intent.wantUse = true;
        return;
      }
      s.mode = 'retake';
      setGoal(s, bpos.x, fin(bpos.y, 0), bpos.z, 'defuse', 1.0);
      return;
    }
  }

  /* rotate to contact */
  var c = AI._contact;
  if (s.rotating && (!c || t - c.t > 14)) s.rotating = false;
  if (!s.rotating && c && c.site && (t - c.t) < 8 && t >= c.t + B.rotDelay && c.site !== mySite) {
    s.rotating = true;
    s.rotateSite = c.site;
  }
  if (s.rotating && c && c.site) {
    var rs = s.rotateSite || c.site;
    var rc = siteCenter(rs);
    if (rc) {
      var rsite = sites && sites[rs];
      var rr = fin(rsite && rsite.plantRadius, 4.5) + 5;
      if (d2d(a.pos.x, a.pos.z, rc.x, rc.z) > rr) {
        s.mode = 'rotate';
        setGoal(s, rc.x, fin(rc.y, 0), rc.z, 'rotate:' + rs, 2.5);
        return;
      }
      if (!s.holdSet || s.holdSite !== rs) setHold(a, s, rs, t);
      var rh = holdPos(s);
      setGoal(s, rh.x, fin(rh.y, 0), rh.z, 'hold:' + rs + ':' + s.holdNode, 1.0);
      s.mode = 'hold';
      return;
    }
  }

  /* long dry spell: one in three anchors pushes out (45 s rule) */
  if (t - AI._contact.t > 45 && t > AI._roundStart + 50 && s.role === 'anchor' && (fin(a.id, 0) % 3) === 0) {
    var pushSite = (s.site === 'A') ? 'B' : 'A';
    var pc = siteCenter(pushSite);
    if (pc) {
      s.mode = 'scout';
      setGoal(s, pc.x, fin(pc.y, 0), pc.z, 'scout:' + pushSite, 2.5);
      return;
    }
  }

  if (!s.holdSet || s.holdSite !== mySite) setHold(a, s, mySite, t);
  var hp = holdPos(s);
  setGoal(s, hp.x, fin(hp.y, 0), hp.z, 'hold:' + mySite + ':' + s.holdNode, 0.9);
  s.mode = 'hold';
}

/* ------------------------------- movement ------------------------------- */
function maybeRepath(a, s, t) {
  var need = s.forceRepath || !s.path || (t - s.pathT) > AI._cfg.repath;
  if (!need) return;
  s.forceRepath = false;
  s.pathT = t;
  if (!NAV.ref || !NAV.nodes) { s.path = null; return; }
  var sn = nearestNode(a.pos);
  var gn = nearestNode(s.goalPos);
  if (sn < 0 || gn < 0) { s.path = null; return; }
  if (sn === gn) { s.path = [gn]; s.pathI = 0; return; }
  var p = astar(sn, gn);
  s.path = p;
  s.pathI = 0;
  if (p && p.length > 1) {
    /* join the path at the next node, never walk backwards to the node we
       are already standing on/between (that caused visible ping-ponging). */
    var n0 = NAV.nodes[p[0]];
    var d0 = n0 ? d2d(a.pos.x, a.pos.z, fin(n0.x, 0), fin(n0.z, 0)) : 0;
    s.pathI = (d0 > 2.0) ? 0 : 1;
  }
}

function steerTo(a, s, t) {
  STEER.arrived = false;
  STEER.x = 0; STEER.z = 0;
  var gp = s.goalPos;
  var dg = d2d(a.pos.x, a.pos.z, gp.x, gp.z);
  if (dg <= s.arriveR) { STEER.arrived = true; return STEER; }
  var tx = gp.x, tz = gp.z;
  if (s.path && s.pathI < s.path.length && NAV.nodes) {
    var guard = 0;
    while (s.pathI < s.path.length && guard++ < 10) {
      var nd = NAV.nodes[s.path[s.pathI]];
      if (!nd) { s.pathI++; continue; }
      var dd = d2d(a.pos.x, a.pos.z, fin(nd.x, 0), fin(nd.z, 0));
      if (dd < 0.95) { s.pathI++; continue; }
      tx = fin(nd.x, 0); tz = fin(nd.z, 0);
      break;
    }
    if (s.pathI >= s.path.length) { tx = gp.x; tz = gp.z; }
  }
  var dx = tx - a.pos.x, dz = tz - a.pos.z;
  var l = Math.sqrt(dx * dx + dz * dz);
  if (l < 1e-4) { STEER.arrived = true; return STEER; }
  STEER.x = dx / l;
  STEER.z = dz / l;
  return STEER;
}

function avoidTeammates(a, mx, mz) {
  var g = CS.Game;
  if (!g || !g.actors) return;
  var actors = g.actors;
  var ax = 0, az = 0;
  for (var i = 0; i < actors.length; i++) {
    var o = actors[i];
    if (!o || o === a || !o.alive || !o.pos) continue;
    var dx = o.pos.x - a.pos.x, dz = o.pos.z - a.pos.z;
    var d2 = dx * dx + dz * dz;
    if (d2 > 4.84 || d2 < 1e-6) continue; /* within 2.2 m */
    var d = Math.sqrt(d2);
    var dot = (dx * mx + dz * mz) / d;
    if (dot <= 0.25) continue;             /* only avoid what is ahead */
    var w = (2.2 - d) / 2.2;
    var side = (dx * mz - dz * mx) >= 0 ? -1 : 1;
    ax += mz * side * w * 1.1;
    az += -mx * side * w * 1.1;
  }
  MOV.x = mx + ax;
  MOV.z = mz + az;
  var l = Math.sqrt(MOV.x * MOV.x + MOV.z * MOV.z);
  if (l > 1) { MOV.x /= l; MOV.z /= l; }
  else if (l < 1e-6) { MOV.x = 0; MOV.z = 0; }
}

function probeBlocked(a, s, t, mx, mz) {
  if (!CS.Collide || typeof CS.Collide.raycast !== 'function') return false;
  if (t < s.probeNextT) return false;
  s.probeNextT = t + 0.13 + (fin(a.id, 0) % 3) * 0.03;
  var l = Math.sqrt(mx * mx + mz * mz);
  if (l < 1e-6) return false;
  SC_O.x = a.pos.x; SC_O.y = a.pos.y + 0.95; SC_O.z = a.pos.z;
  SC_D.x = mx / l; SC_D.y = 0; SC_D.z = mz / l;
  var hit;
  try { hit = CS.Collide.raycast(SC_O, SC_D, 1.15); } catch (e) { return false; }
  if (!hit || !hit.hit || !(hit.dist < 1.1)) return false;
  var sol = hit.solid;
  var top = sol ? (fin(sol.y, 0) + fin(sol.h, 0) * 0.5) : a.pos.y;
  if (top - a.pos.y < 0.66) {
    if (t > s.jumpUntil) s.jumpUntil = t + 0.18;   /* low obstacle: hop */
  } else if (t - s.lastBlockT > 0.8) {
    s.lastBlockT = t;
    s.forceRepath = true;
    s.pathT = -999;
  }
  return true;
}

function holdBehavior(a, s, t) {
  var it = a.intent;
  it.wantWalk = true;
  if (t > s.holdCrouchRe) {
    s.holdCrouchRe = t + CS.rand(2.0, 5.0);
    s.holdCrouch = Math.random() < 0.45;
  }
  it.wantCrouch = s.holdCrouch;
  if (t > s.jiggleT) {
    s.jiggleT = t + CS.rand(1.6, 4.5);
    s.jiggleDir = Math.random() < 0.5 ? -1 : 1;
    s.jiggleUntil = t + 0.22 + Math.random() * 0.3;
  }
  if (t < s.jiggleUntil && s.holdNode >= 0 && NAV.nodes) {
    var hn = NAV.nodes[s.holdNode];
    if (hn && d2d(a.pos.x, a.pos.z, fin(hn.x, 0), fin(hn.z, 0)) < 2.5) {
      var rx = Math.cos(s.holdYaw), rz = -Math.sin(s.holdYaw);
      it.moveX = rx * s.jiggleDir * 0.5;
      it.moveZ = rz * s.jiggleDir * 0.5;
    }
  }
}

function movement(a, s, t, dt) {
  var it = a.intent;
  it.wantJump = t < s.jumpUntil;

  /* stop for plant / defuse / pickup */
  if (s.wantUseNow) {
    it.moveX = 0; it.moveZ = 0;
    it.wantWalk = true;
    s.fight = false;
    return;
  }

  var fighting = !!(s.target && s.hasLOS && s.aware > 0.45);
  s.fight = fighting;
  var mx = 0, mz = 0, moving = false;

  if (s.mode === 'blind') {
    it.wantCrouch = true;
    it.wantWalk = true;
    var lx = s.lastKnownX, lz = s.lastKnownZ;
    if (lx !== undefined && lz !== undefined) {
      var bx = a.pos.x - lx, bz = a.pos.z - lz;
      var bl = Math.sqrt(bx * bx + bz * bz);
      if (bl > 0.001 && bl < 9) { mx = bx / bl * 0.7; mz = bz / bl * 0.7; moving = true; }
    }
  } else {
    var urgent = (s.mode === 'retake' || s.mode === 'goto-plant' ||
                  s.mode === 'plant' || s.mode === 'pickup' || s.mode === 'defuse');
    /* only a bot that is already on its hold angle duels in place; everyone
       else keeps moving toward the objective with a strafe overlay (bots
       pinned at spawn "duelling" a distant target was the old failure). */
    var holdBound = false;
    if (s.mode === 'hold') {
      var hp0 = holdPos(s);
      if (hp0 && d2d(a.pos.x, a.pos.z, fin(hp0.x, 0), fin(hp0.z, 0)) > 4.0) holdBound = true;
    }
    var duelInPlace = fighting && s.mode === 'hold' && !holdBound;

    if (duelInPlace) {
      /* strafe-duel on the angle */
      var tx = s.target.pos.x - a.pos.x, tz = s.target.pos.z - a.pos.z;
      var d = Math.sqrt(tx * tx + tz * tz) || 0.001;
      tx /= d; tz /= d;
      if (t > s.strafeT) { s.strafeT = t + CS.rand(0.4, 0.9); s.strafe = -s.strafe; }
      var rx = tz, rz = -tx;
      var range = weaponRange(a);
      var fwd = 0;
      if (d > Math.min(range * 0.75, 26) && d > 14) fwd = 0.75;
      else if (d < 4.5) fwd = -0.8;
      else if (d < 8 && a.health < 60) fwd = -0.5;
      mx = tx * fwd + rx * s.strafe;
      mz = tz * fwd + rz * s.strafe;
      moving = true;
      if (fwd === 0 && d > 16) {
        if (t > s.crouchRe) { s.crouchRe = t + CS.rand(0.6, 1.4); s.crouchWant = Math.random() < 0.35; }
        it.wantCrouch = s.crouchWant;
      }
    } else {
      maybeRepath(a, s, t);
      var st = steerTo(a, s, t);
      if (st.arrived) {
        if (s.mode === 'hold') holdBehavior(a, s, t);
        else if (s.mode === 'retreat') it.wantCrouch = true;
        it.moveX = 0; it.moveZ = 0;
        return;
      }
      mx = st.x; mz = st.z; moving = true;
      if (s.mode === 'retreat') it.wantCrouch = true;
      if (fighting && s.target && s.mode !== 'retreat') {
        /* strafe a little while still pushing / retaking / rotating */
        var ttx = s.target.pos.x - a.pos.x, ttz = s.target.pos.z - a.pos.z;
        var td = Math.sqrt(ttx * ttx + ttz * ttz) || 0.001;
        if (t > s.strafeT) { s.strafeT = t + CS.rand(0.4, 0.9); s.strafe = -s.strafe; }
        var prx = ttz / td, prz = -ttx / td;
        var wgt = urgent ? 0.45 : 0.6;
        mx = mx * 0.82 + prx * s.strafe * wgt;
        mz = mz * 0.82 + prz * s.strafe * wgt;
      }
    }
  }

  if (!moving) { it.moveX = 0; it.moveZ = 0; return; }
  var ln = Math.sqrt(mx * mx + mz * mz);
  if (ln < 1e-6) { it.moveX = 0; it.moveZ = 0; return; }
  mx /= ln; mz /= ln;
  /* local avoidance + wall probe */
  avoidTeammates(a, mx, mz);
  if (probeBlocked(a, s, t, MOV.x, MOV.z)) {
    if (t < s.jumpUntil) it.wantJump = true;
  }
  it.moveX = MOV.x;
  it.moveZ = MOV.z;
}

/* -------------------------------- combat -------------------------------- */
function weaponDef(a) {
  var w = a.weapon;
  if (!w) return null;
  if (w.def) return w.def;
  if (CS.Weapons && CS.Weapons.getDef && w.id) {
    var d = CS.Weapons.getDef(w.id);
    if (d) return d;
  }
  return null;
}

function weaponRange(a) {
  var d = weaponDef(a);
  if (!d) return 60;
  if (d.slot === 'knife') return 2.0;
  return fin(d.range, 60);
}

function requestSlot(a, s, t, slot) {
  if (t < s.slotReqT + 1.5) return;
  var slots = a.slots || {};
  var wantId = slot === 'primary' ? slots.primary : (slot === 'secondary' ? slots.secondary : 'knife');
  if (!wantId) return;
  var cur = a.weapon ? a.weapon.id : null;
  if (cur === wantId) return;
  a.intent.wantSlot = slot;
  s.slotReqT = t;
}

function roundStartWeapon(a, s, t) {
  if (t - AI._roundStart > 3.5) return;
  var slots = a.slots || {};
  var cur = a.weapon ? a.weapon.id : null;
  if (slots.primary && cur !== slots.primary) requestSlot(a, s, t, 'primary');
}

function teammateBlocking(a, s, range) {
  var g = CS.Game;
  if (!g || typeof g.raycastActors !== 'function') return false;
  var cp = Math.cos(s.curPitch);
  SC_O.x = a.pos.x; SC_O.y = a.pos.y + fin(a.eyeHeight, 1.62); SC_O.z = a.pos.z;
  SC_D.x = Math.sin(s.curYaw) * cp;
  SC_D.y = Math.sin(s.curPitch);
  SC_D.z = Math.cos(s.curYaw) * cp;
  var res;
  try { res = g.raycastActors(SC_O, SC_D, range, a.id); } catch (e) { return false; }
  if (res && res.actor && res.actor.team === a.team) return true;
  return false;
}

function combat(a, s, t, dt) {
  var it = a.intent;
  var w = a.weapon;
  if (!w) return;
  var def = weaponDef(a);
  var mag = def ? fin(def.mag, 0) : 0;

  /* ammo management */
  if (mag > 0) {
    if (w.reloading > 0) return;
    if (w.ammo <= 0) {
      if (fin(w.reserve, 0) > 0) { it.wantReload = true; return; }
      if (a.slots && a.slots.secondary) { requestSlot(a, s, t, 'secondary'); return; }
      return;
    }
  }
  var tgt = s.target;
  if (!tgt || !tgt.alive || !s.hasLOS) return;
  if (s.aware < 0.97) return;
  if (t < fin(s.flashReaction, 0)) return;
  if (s.wantUseNow && s.mode === 'defuse') return;

  var range = def ? fin(def.range, 60) : 60;
  if (def && def.slot === 'knife') range = 2.0;
  var tdx = tgt.pos.x - a.pos.x, tdz = tgt.pos.z - a.pos.z;
  var dist = Math.sqrt(tdx * tdx + tdz * tdz);
  if (dist > range * 0.98) {
    if (a.slots && a.slots.primary && (!a.weapon || a.weapon.id !== a.slots.primary)) requestSlot(a, s, t, 'primary');
    return;
  }

  /* must be settled on target */
  var dyaw = Math.abs(CS.angWrap(s.curYaw - s.desYaw));
  var dpitch = Math.abs(s.curPitch - s.desPitch);
  var tol = Math.max(0.032, s.curErr * 1.7);
  if (dyaw > tol || dpitch > tol) { s.burstLeft = 0; return; }

  /* fresh LOS check (memory can be a frame stale) */
  var eyeY = a.pos.y + fin(a.eyeHeight, 1.62);
  var chestY = tgt.pos.y + (tgt.crouching ? 0.90 : 1.28);
  if (!losClear(a.pos.x, eyeY, a.pos.z, tgt.pos.x, chestY, tgt.pos.z)) {
    s.hasLOS = false;
    s.burstLeft = 0;
    return;
  }

  /* sniper: hold for a clean shot */
  var sniper = def && (def.id === 'awp' || fin(def.zoom, 0) > 0 ||
    (fin(def.damage, 0) >= 90 && !def.auto && fin(def.rpm, 0) <= 90));
  if (sniper) {
    var velx = a.vel ? fin(a.vel.x, 0) : 0;
    var velz = a.vel ? fin(a.vel.z, 0) : 0;
    var still = Math.sqrt(velx * velx + velz * velz) < 0.9;
    if (!still || t < s.sniperReadyT) return;
    if (dyaw > 0.02 || dpitch > 0.02) return;
    if (teammateBlocking(a, s, range)) return;
    it.wantFire = true;
    s.lastFire = t;
    s.sniperReadyT = t + CS.rand(0.9, 1.4);
    it.wantCrouch = true;
    return;
  }

  if (s.burstPause > 0) { s.burstPause -= dt; return; }
  var auto = !!(def && def.auto);
  if (!auto && t < s.nextTap) return;
  if (auto && s.burstLeft <= 0) s.burstLeft = CS.randInt(AI._cfg.burstMin, AI._cfg.burstMax);

  if (teammateBlocking(a, s, range)) return;

  it.wantFire = true;
  s.lastFire = t;
  s.sprayShots++;
  if (auto) {
    s.burstLeft--;
    if (s.burstLeft <= 0) {
      s.burstPause = CS.rand(0.20, 0.45);
      s.sprayShots = 0;
    }
  } else {
    var rpm = def ? fin(def.rpm, 300) : 300;
    s.nextTap = t + Math.max(0.18, 60 / Math.max(30, rpm)) * CS.rand(1.3, 2.2);
    s.sprayShots = 0;
  }
  if (dist > 16) it.wantCrouch = true;
}

function passiveReload(a, s, t) {
  var w = a.weapon;
  if (!w || !w.def) return;
  var mag = fin(w.def.mag, 0);
  if (mag <= 0) return;
  if (w.reloading > 0) return;
  if (w.ammo <= 0) { if (fin(w.reserve, 0) > 0) a.intent.wantReload = true; return; }
  var quiet = !(s.target && s.hasLOS && s.aware > 0.9);
  if (quiet && w.ammo < mag * 0.5 && fin(w.reserve, 0) > 0) a.intent.wantReload = true;
}

/* ------------------------------- grenades ------------------------------- */
function pickGrenade(a, s, t) {
  var bomb = AI._bomb;
  var isT = a.team === 'T';
  function has(type) { return fin(a.grenades && a.grenades[type], 0) > 0; }
  if (isT && !bomb.planted) {
    var site = siteCenter(s.site || AI._planSite);
    if (!site) return null;
    var d = d2d(a.pos.x, a.pos.z, fin(site.x, 0), fin(site.z, 0));
    if (d < 7 || d > 32) return null;
    var r = Math.random();
    if (has('flash') && r < 0.45) return { type: 'flash', pos: site };
    if (has('smoke') && r < 0.72) return { type: 'smoke', pos: site };
    if (has('molly') && r < 0.88) return { type: 'molly', pos: site };
    if (has('he')) return { type: 'he', pos: site };
    return null;
  }
  if (!isT && bomb.planted) {
    var bp = bomb.pos;
    if (!bp) {
      var sk = AI._plantSite || bomb.site;
      bp = siteCenter(sk);
    }
    if (!bp) return null;
    var dd = d2d(a.pos.x, a.pos.z, fin(bp.x, 0), fin(bp.z, 0));
    if (dd < 5 || dd > 30) return null;
    var r2 = Math.random();
    if (has('flash') && r2 < 0.5) return { type: 'flash', pos: bp };
    if (has('he') && r2 < 0.72) return { type: 'he', pos: bp };
    if (has('molly') && r2 < 0.88) return { type: 'molly', pos: bp };
    if (has('smoke')) return { type: 'smoke', pos: bp };
    return null;
  }
  return null;
}

function grenadeLogic(a, s, t, dt) {
  var it = a.intent;
  var B = AI._cfg;
  if (s.nadePending) {
    var pid = s.nadePending;
    var cnt = fin(a.grenades && a.grenades[pid], 0);
    if (cnt < s.nadePrev || t - s.nadeArm > 0.45) {
      if (cnt < s.nadePrev) AI._stats.fires += 0; /* thrown */
      s.nadePending = null;
      s.nadeCd = t + CS.rand(B.nadeCdMin, B.nadeCdMax);
    } else {
      it.wantGrenade = pid;
      it.grenadeUnderhand = !!(s.nadeTarget && d2d(a.pos.x, a.pos.z, s.nadeTarget.x, s.nadeTarget.z) < 8);
      var dx = s.nadeTarget.x - a.pos.x;
      var dy = (s.nadeTarget.y + 0.4) - (a.pos.y + fin(a.eyeHeight, 1.62));
      var dz = s.nadeTarget.z - a.pos.z;
      var h = Math.sqrt(dx * dx + dz * dz) || 1;
      var wantYaw = Math.atan2(dx, dz);
      var wantPitch = cl(Math.atan2(dy, h) + 0.22 + Math.min(0.5, h * 0.012), -0.2, 1.1);
      var maxStep = 8 * dt;
      var dyaw = CS.angWrap(wantYaw - s.curYaw);
      if (Math.abs(dyaw) > maxStep) s.curYaw += (dyaw > 0 ? 1 : -1) * maxStep;
      else s.curYaw = wantYaw;
      var dp = wantPitch - s.curPitch;
      if (Math.abs(dp) > maxStep) s.curPitch += (dp > 0 ? 1 : -1) * maxStep;
      else s.curPitch = wantPitch;
      it.aimYaw = s.curYaw;
      it.aimPitch = s.curPitch;
    }
    return;
  }
  if (s.nadeCount >= B.nadeMax) return;
  if (t < s.nadeCd) return;
  if (!a.grenades) return;
  if (s.fight) return;
  if (t - s.lastFire < 0.8) return;
  if (AI._lastNade > 0 && t - AI._lastNade < 1.5) return;
  var pick = pickGrenade(a, s, t);
  if (!pick) return;
  if (fin(a.grenades[pick.type], 0) <= 0) return;
  if (Math.random() > B.nadeChance) { s.nadeCd = t + CS.rand(4, 8); return; }
  s.nadePending = pick.type;
  s.nadeArm = t;
  s.nadePrev = fin(a.grenades[pick.type], 0);
  s.nadeTarget.x = fin(pick.pos.x, 0);
  s.nadeTarget.y = fin(pick.pos.y, 0);
  s.nadeTarget.z = fin(pick.pos.z, 0);
  s.nadeCount++;
  AI._lastNade = t;
}

/* -------------------------------- exports ------------------------------- */
AI._explicit = false;
var _origInit = AI.init;
AI.init = function (d) {
  _origInit.call(AI, d);
  AI._explicit = true;
};
AI.cfg = function () { return AI._cfg; };

})(window.CS);
