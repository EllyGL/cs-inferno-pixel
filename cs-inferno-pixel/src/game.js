/* =========================================================================
   game.js — LEAD: actors, player controller, rounds, economy, bomb, loop
   ========================================================================= */
(function (CS) {
'use strict';

var Game = CS.Game = {
  /* ------------------------------ state ------------------------------ */
  actors: [],
  player: null,
  time: 0,
  state: 'menu',            // 'menu' | 'playing' | 'paused' | 'matchover'
  paused: false,
  difficulty: 2,
  input: { keys: {}, mouseDX: 0, mouseDY: 0, fire: false, alt: false },
  round: {
    phase: 'freeze', timer: 0, num: 0, scoreT: 0, scoreCT: 0,
    bombPlanted: false, bombTimer: 0, winner: null, reason: '',
    plantProgress: 0, defuseProgress: 0, lossStreakT: 0, lossStreakCT: 0,
    matchOver: false
  },
  bomb: { planted: false, pos: { x: 0, y: 0, z: 0 }, carrier: null, dropped: null, timer: 0, beep: 0 },
  shakeAmount: 0,
  flashAlpha: 0,
  spectateId: null,
  deathCam: null,
  corpses: [],
  _lastHudMoney: 0,
  _errSeen: {},
  _pixelScale: 4,
  _volume: 0.6,

  /* ------------------------------ boot ------------------------------ */
  boot: function () {
    var canvas = document.getElementById('view');
    if (!canvas) throw new Error('no #view canvas');
    CS.Engine.init(canvas);
    this.canvas = CS.Engine.canvas || canvas;
    this.fallback2d = !!CS.Engine.isFallback;

    var solids = (CS.MAP.solids || []).concat(CS.MAP.decor || []);
    CS.Collide.build(CS.MAP.solids || []);
    CS.Engine.buildWorld(solids);
    // sky & fog from the map palette
    var sky = CS.MAP.sky === undefined ? 0x232a36 : CS.MAP.sky;
    CS.Engine.setSkyColor(sky);

    if (CS.HUD) this._safe('HUD.init', function () { CS.HUD.init(); });
    if (this.fallback2d && CS.HUD && CS.HUD.notify) {
      setTimeout(function () {
        try { CS.HUD.notify('兼容渲染模式（无 WebGL）· 可正常游玩；想用 WebGL 请开启浏览器“使用图形加速”', 6000); } catch (e) { }
      }, 500);
    }
    if (CS.Audio) this._safe('Audio.init', function () { CS.Audio.init(); });
    if (CS.AI) this._safe('AI.init', function () { CS.AI.init(this.difficulty); }, this);

    this.createActors();
    this.bindInput();
    this.applySettings();

    // ---- debug/QA hooks (harmless during normal play) ----
    try {
      var q = (window.location && window.location.search) || '';
      if (q.indexOf('gltest') >= 0) {
        var g2 = CS.Engine.gl, cv = document.getElementById('view');
        g2.bindFramebuffer(g2.FRAMEBUFFER, null);
        g2.viewport(0, 0, cv.width, cv.height);
        g2.clearColor(1, 0, 1, 1);
        g2.clear(g2.COLOR_BUFFER_BIT | g2.DEPTH_BUFFER_BIT);
        document.title = 'GLTEST ok ' + cv.width + 'x' + cv.height;
        return this;
      }
      if (q.indexOf('diag') >= 0) {
        var selfD = this;
        setInterval(function () {
          try {
            var E = CS.Engine, p = selfD.player, el = document.getElementById('err');
            if (!el) return;
            var gl = E.gl;
            var fb = gl ? gl.checkFramebufferStatus(gl.FRAMEBUFFER) : '2d';
            el.style.display = 'block';
            el.style.zIndex = 999;
            el.textContent = 'DIAG state=' + selfD.state + ' phase=' + (selfD.round && selfD.round.phase) +
              '\ncam=' + [E.eye.x, E.eye.y, E.eye.z].map(function (v) { return v.toFixed(1); }).join(',') +
              ' yaw=' + (E.yaw * 57.3).toFixed(0) + ' pitch=' + (E.pitch * 57.3).toFixed(0) + ' fov=' + E.fov.toFixed(0) +
              '\nplayer=' + (p ? [p.pos.x, p.pos.y, p.pos.z].map(function (v) { return v.toFixed(1); }).join(',') + ' h=' + p.health + ' alive=' + p.alive : 'none') +
              '\ndraws=' + E.stats.draws + ' boxes=' + E.stats.boxes + ' world=' + E.worldCount + ' bills=' + E.stats.bills +
              ' canvas=' + E.canvas.width + 'x' + E.canvas.height + ' lr=' + E.lrW + 'x' + E.lrH +
              ' mode=' + (E.mode || 'webgl') + ' q=' + (E._quality === undefined ? '-' : E._quality.toFixed(2)) +
              ' auto=' + (E._autoScale === undefined ? '-' : E._autoScale.toFixed(2)) +
              ' ft=' + (E._ftAvg === undefined ? '-' : E._ftAvg.toFixed(1)) + 'ms' +
              '\nfps=' + (CS.Perf ? CS.Perf.fps : '?') + ' fbStatus=' + fb + ' glErr=' + gl.getError() +
              ' errors=' + (Object.keys(selfD._errSeen).join(',') || 'none');
          } catch (e) { }
        }, 300);
      }
      if (q.indexOf('nosky') >= 0) CS.Engine._drawSky = null;
      if (q.indexOf('nomodel') >= 0) this.debugNoViewmodel = true;
      if (q.indexOf('noactors') >= 0) this.debugNoActors = true;
      if (q.indexOf('noworld') >= 0) this.debugNoWorld = true;
      var mc = /cam=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/.exec(q);
      if (mc) this.debugCam = { x: +mc[1], y: +mc[2], z: +mc[3], yaw: +mc[4] * CS.DEG, pitch: +mc[5] * CS.DEG };
      var selfA = this;
      if (q.indexOf('autoplay') >= 0) {
        setTimeout(function () { selfA.startMatch(); }, 60);
        if (q.indexOf('nohud') >= 0) {
          var h = document.getElementById('hud');
          if (h && h.style) h.style.display = 'none';
        }
      }
      var mw = /[?&]weapon=([a-z0-9_]+)/.exec(q);
      if (mw) setTimeout(function () {
        try { if (CS.Weapons && CS.Game.player) CS.Weapons.give(CS.Game.player, mw[1], { fullAmmo: true }); } catch (e) { }
      }, 130);
      var mmn = /[?&]menu=([a-zA-Z]+)/.exec(q);
      if (mmn) setTimeout(function () {
        try { if (CS.HUD && CS.HUD.setMenu) CS.HUD.setMenu(mmn[1]); } catch (e) { }
      }, 450);
      var ffm = /[?&]ff=([\d.]+)/.exec(q);
      if (ffm) setTimeout(function () { try { selfA.fastForward(+ffm[1]); } catch (e) { } }, 220);
      // QA: spawn a smoke cloud at a world position (tests depth-ordered effects)
      var smm = /[?&]smokeat=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/.exec(q);
      if (smm) setTimeout(function () {
        try {
          if (CS.Nades && CS.Nades.debugSmokeAt) CS.Nades.debugSmokeAt({ x: +smm[1], y: +smm[2], z: +smm[3] });
        } catch (e) { }
      }, 640);
      // QA: fake a planted C4 at a world position (tests depth-ordered effects)
      var c4m = /[?&]c4at=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/.exec(q);
      if (c4m) setTimeout(function () {
        try {
          selfA.round.bombPlanted = true; selfA.bomb.planted = true;
          selfA.bomb.pos = { x: +c4m[1], y: +c4m[2], z: +c4m[3] };
          selfA.round.bombTimer = 35; selfA.bomb.timer = 35; selfA.bomb.beep = 0;
        } catch (e) { }
      }, 600);
      var mp = /pos=(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/.exec(q);
      if (mp && this.player) { this.player.pos.x = +mp[1]; this.player.pos.y = +mp[2]; this.player.pos.z = +mp[3]; }
      var my = /yaw=(-?[\d.]+)/.exec(q);
      if (my && this.player) this.player.yaw = +my[1] * CS.DEG;
      var mpitch = /pitch=(-?[\d.]+)/.exec(q);
      if (mpitch && this.player) this.player.pitch = +mpitch[1] * CS.DEG;
    } catch (e) { }

    var self = this;
    window.addEventListener('resize', function () { CS.Engine.resize(); });

    // run loop
    var last = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    this._running = true;
    function frame(now) {
      if (!self._running) return;
      now = now || (typeof performance !== 'undefined' ? performance.now() : Date.now());
      var dt = Math.min(0.05, Math.max(0.0001, (now - last) / 1000));
      last = now;
      self._safe('tick', function () { self.tick(dt); });
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    return this;
  },

  _safe: function (label, fn, ctx) {
    try { return fn.call(ctx || this); }
    catch (e) {
      if (!this._errSeen[label]) {
        this._errSeen[label] = (e && e.stack) || String(e);
        console.error('[' + label + ']', e);
      }
      return null;
    }
  },

  applySettings: function () {
    var s = (CS.HUD && CS.HUD.settings) || {};
    this._pixelScale = s.pixelScale || 4;
    this.difficulty = s.difficulty || 2;
    if (CS.Engine && CS.Engine.pixelScale !== this._pixelScale) CS.Engine.setPixelScale(this._pixelScale);
    if (CS.Audio && s.volume !== undefined) CS.Audio.setVolume(s.volume);
    if (CS.AI && CS.AI.init) this._safe('AI.init', function () { CS.AI.init(this.difficulty); }, this);
    var el = document.getElementById('view');
    if (el && el.style) el.style.cursor = 'none';
  },

  getSensitivity: function () {
    var s = (CS.HUD && CS.HUD.settings) || {};
    return (s.sensitivity === undefined ? 1 : s.sensitivity);
  },

  /* ------------------------------ actors ------------------------------ */
  createActors: function () {
    var self = this;
    this.actors = [];
    this.player = this.makeActor(0, 'CT', false, 'YOU');
    this.actors.push(this.player);
    var ctNames = ['Sable', 'Frost', 'Kilo', 'Vex'];
    var tNames = ['Ravik', 'Dune', 'Mora', 'Talon', 'Zed'];
    for (var i = 0; i < 4; i++) this.actors.push(this.makeActor(1 + i, 'CT', true, ctNames[i]));
    for (var j = 0; j < 5; j++) this.actors.push(this.makeActor(5 + j, 'T', true, tNames[j]));
    this.round.scoreT = 0; this.round.scoreCT = 0;
    this.round.num = 0;
    this.spawnAll();
    return this.actors;
  },

  makeActor: function (id, team, isBot, name) {
    var sp = this.spawnPoint(team, id);
    return {
      id: id, name: name, team: team, isBot: isBot,
      pos: { x: sp.x, y: sp.y, z: sp.z }, vel: { x: 0, y: 0, z: 0 },
      yaw: sp.yaw, pitch: 0,
      radius: 0.36, height: 1.75, eyeHeight: 1.62, targetHeight: 1.75,
      crouching: false, walking: false, onGround: true, frozen: false,
      health: 100, armor: 0, helmet: false, alive: true,
      money: 800,
      weapon: null, slots: { primary: null, secondary: null, knife: true },
      grenades: { he: 0, flash: 0, smoke: 0, molly: 0, decoy: 0 },
      selectedGrenade: null,
      kills: 0, deaths: 0, assists: 0,
      hasBomb: false, hasKit: false,
      flashUntil: 0, flashStrength: 0, flashDuration: 0.01,
      walkCycle: 0, footstepT: 0, deathTime: 0,
      lastShotTime: -99, lastDamageTime: -99,
      intent: {
        moveX: 0, moveZ: 0, wantFire: false, wantReload: false, wantSlot: null,
        aimYaw: 0, aimPitch: 0, wantJump: false, wantCrouch: false, wantWalk: false,
        wantUse: false, targetId: null, wantGrenade: null, grenadeUnderhand: false
      },
      ai: {}
    };
  },

  spawnPoint: function (team, id) {
    var list = (CS.MAP.spawns && CS.MAP.spawns[team]) || [];
    if (!list.length) return { x: 0, y: 0, z: 0, yaw: 0 };
    var p = list[id % list.length];
    return { x: p.x, y: p.y, z: p.z, yaw: p.yaw || 0 };
  },

  spawnAll: function () {
    for (var i = 0; i < this.actors.length; i++) this.spawnActor(this.actors[i]);
  },

  spawnActor: function (a) {
    var sp = this.spawnPoint(a.team, a.id);
    a.pos.x = sp.x; a.pos.y = sp.y; a.pos.z = sp.z;
    a.vel.x = a.vel.y = a.vel.z = 0;
    a.yaw = sp.yaw; a.pitch = 0;
    a.health = 100; a.alive = true; a.deathTime = 0;
    a.armor = 0; a.helmet = false; a.hasKit = false;
    a.height = 1.75; a.targetHeight = 1.75; a.eyeHeight = 1.62; a.crouching = false;
    a.onGround = true; a.frozen = true;
    a.grenades = { he: 0, flash: 0, smoke: 0, molly: 0, decoy: 0 };
    a.selectedGrenade = null;
    a.hasBomb = false;
    a.flashUntil = 0; a.flashStrength = 0;
    a.walkCycle = 0; a.footstepT = 0;
    a.intent.wantFire = false; a.intent.wantReload = false; a.intent.wantGrenade = null;
    a.intent.wantUse = false; a.intent.moveX = 0; a.intent.moveZ = 0; a.intent.wantSlot = null;
    a.slots.primary = null;
    a.slots.secondary = a.team === 'T' ? 'glock' : 'usp';
    a.weapon = null;
    if (CS.Weapons) {
      if (CS.Weapons.resetPlayerLoadout) CS.Weapons.resetPlayerLoadout(a, a.team);
      else if (CS.Weapons.give) CS.Weapons.give(a, a.slots.secondary, { fullAmmo: true });
    }
  },

  /* ------------------------------ input ------------------------------ */
  bindInput: function () {
    var self = this, input = this.input;
    var canvas = this.canvas;
    if (!canvas) return;

    window.addEventListener('keydown', function (e) {
      var code = e.code || e.key;
      if (CS.HUD && CS.HUD.isMenuOpen && CS.HUD.isMenuOpen()) { /* HUD owns keys */ }
      input.keys[code] = true;
      if (self.state === 'menu') return;
      switch (code) {
        case 'KeyR':
          if (self.player && self.player.alive) self.player.intent.wantReload = true;
          break;
        case 'Digit1': self.player && (self.player.intent.wantSlot = 'primary'); break;
        case 'Digit2': self.player && (self.player.intent.wantSlot = 'secondary'); break;
        case 'Digit3': self.player && (self.player.intent.wantSlot = 'knife'); break;
        case 'Digit4': self.selectGrenade('he'); break;
        case 'Digit5': self.selectGrenade('flash'); break;
        case 'Digit6': self.selectGrenade('smoke'); break;
        case 'Digit7': self.selectGrenade('molly'); break;
        case 'Digit8': self.selectGrenade('decoy'); break;
        case 'KeyG': self.dropBomb(); break;
        case 'KeyM': self.toggleMute(); break;
        case 'KeyV': self.cyclePixelScale(); break;
        case 'Escape':
          if (self.state === 'playing' && !(CS.HUD && CS.HUD.isMenuOpen && CS.HUD.isMenuOpen())) self.pause();
          break;
      }
      if (['Space', 'Tab', 'KeyB', 'Escape'].indexOf(code) >= 0) {
        if (code !== 'Space') { try { e.preventDefault(); } catch (er) { } }
      }
    }, true);

    window.addEventListener('keyup', function (e) {
      input.keys[e.code || e.key] = false;
    }, true);

    canvas.addEventListener('mousedown', function (e) {
      if (self.state !== 'playing' || (CS.HUD && CS.HUD.isMenuOpen && CS.HUD.isMenuOpen())) return;
      if (!self.locked) { self.requestLock(); return; }
      if (e.button === 0) { input.fire = true; self.onFirePressed(); }
      if (e.button === 2) { input.alt = true; self.onAltPressed(); }
    });
    window.addEventListener('mouseup', function (e) {
      if (e.button === 0) input.fire = false;
      if (e.button === 2) input.alt = false;
    });
    canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    window.addEventListener('mousedown', function (e) {
      if (self.state !== 'playing' || self.locked) return;
      if (CS.HUD && CS.HUD.isMenuOpen && CS.HUD.isMenuOpen()) return;
      self.requestLock();
    });

    window.addEventListener('mousemove', function (e) {
      if (self.state !== 'playing' || !self.locked) return;
      input.mouseDX += (e.movementX || 0);
      input.mouseDY += (e.movementY || 0);
    });

    document.addEventListener('pointerlockchange', function () {
      self.locked = (document.pointerLockElement === canvas);
      if (!self.locked && self.state === 'playing' && !self._pausingSelf) self.pause();
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden && self.state === 'playing') self.pause();
    });

    if (CS.HUD) {
      var self2 = this;
      // HUD resumes/pauses through Game API; nothing else needed
    }
  },

  requestLock: function () {
    var c = this.canvas;
    if (!c || this.state !== 'playing') return;
    try {
      var p = c.requestPointerLock && c.requestPointerLock();
      if (p && p.catch) p.catch(function () { });
    } catch (e) { }
  },

  /* ---------------------------- player input ---------------------------- */
  onFirePressed: function () {
    var p = this.player;
    if (!p || !p.alive) return;
    // grenade throw is edge triggered
    if (p.selectedGrenade && CS.Nades && CS.Nades.hasSelected && CS.Nades.hasSelected(p)) {
      this._safe('Nades.throwSelected', function () { CS.Nades.throwSelected(p, this.input.alt); }, this);
      p.intent.wantFire = false;
      this._nadeThrowCooldown = 0.3;
    }
  },
  onAltPressed: function () {
    var p = this.player;
    if (!p || !p.weapon) return;
    if (p.weapon.def && p.weapon.def.zoom) {
      p.weapon.zoom = p.weapon.zoom ? 0 : 1;
      if (CS.Audio) CS.Audio.play('awp_zoom', { volume: 0.6 });
    }
  },
  selectGrenade: function (type) {
    var p = this.player;
    if (!p || !p.alive || !CS.Nades) return;
    if (CS.Nades.select(p, type)) {
      if (CS.Audio) CS.Audio.play('ui_click', { volume: 0.4 });
    }
  },
  dropBomb: function () {
    var p = this.player;
    if (!p || !p.hasBomb) return;
    p.hasBomb = false;
    this.bomb.dropped = { pos: { x: p.pos.x, y: p.pos.y + 0.1, z: p.pos.z } };
    if (CS.HUD) CS.HUD.notify('炸弹已丢弃');
  },

  /* ------------------------------ loop ------------------------------ */
  tick: function (dt) {
    this.time += dt;
    if (this.state === 'menu') {
      this.renderMenuBackground(dt);
      if (CS.HUD) { CS.HUD.settings; this._safe('HUD.update', function () { CS.HUD.update(dt); }); }
      return;
    }
    if (this.state === 'paused') {
      this.render(dt);
      if (CS.HUD) this._safe('HUD.update', function () { CS.HUD.update(dt); });
      return;
    }
    if (this.state === 'matchover') {
      this.render(dt);
      if (CS.HUD) this._safe('HUD.update', function () { CS.HUD.update(dt); });
      return;
    }

    this.applyRuntimeSettings();
    if (this.player && this.player.alive) this.updatePlayerInput(dt);

    if (CS.AI) this._safe('AI.update', function () { CS.AI.update(dt); });

    this.updateRound(dt);

    for (var i = 0; i < this.actors.length; i++) this.updateActor(this.actors[i], dt);
    this.updateBomb(dt);
    this.updateCorpses(dt);

    if (CS.Weapons) this._safe('Weapons.update', function () { CS.Weapons.update(dt); });
    if (CS.Nades) this._safe('Nades.update', function () { CS.Nades.update(dt); });
    if (CS.Particles) CS.Particles.update(dt);

    this.shakeAmount = Math.max(0, this.shakeAmount - dt * 2.4);
    this.input.mouseDX = 0; this.input.mouseDY = 0;

    this.render(dt);

    if (CS.HUD) this._safe('HUD.update', function () { CS.HUD.update(dt); });
    if (CS.Perf) CS.Perf.update(dt);
  },

  /* QA: run N seconds of simulation synchronously, then render once */
  fastForward: function (seconds) {
    var n = Math.min(12000, Math.max(0, Math.floor(seconds * 60)));
    this._suppressRender = true;
    for (var i = 0; i < n; i++) {
      try { this.tick(1 / 60); } catch (e) { }
    }
    this._suppressRender = false;
    this.render(1 / 60);
  },

  applyRuntimeSettings: function () {
    var s = (CS.HUD && CS.HUD.settings) || {};
    if (s.pixelScale && s.pixelScale !== this._pixelScale) {
      this._pixelScale = s.pixelScale;
      CS.Engine.setPixelScale(s.pixelScale);
    }
    if (s.volume !== undefined && s.volume !== this._volume) {
      this._volume = s.volume;
      if (CS.Audio) CS.Audio.setVolume(s.volume);
    }
    if (s.difficulty && s.difficulty !== this.difficulty) {
      this.difficulty = s.difficulty;
      if (CS.AI && CS.AI.init) CS.AI.init(s.difficulty);
    }
  },

  updatePlayerInput: function (dt) {
    var p = this.player, inp = this.input;
    // mouse look
    var sens = 0.0022 * this.getSensitivity() * (p.weapon && p.weapon.zoom ? 0.45 : 1);
    p.yaw += inp.mouseDX * sens;
    p.pitch -= inp.mouseDY * sens;
    p.pitch = CS.clamp(p.pitch, -1.5, 1.5);
    p.yaw = CS.angWrap(p.yaw);

    var k = inp.keys;
    var fwd = (k['KeyW'] ? 1 : 0) - (k['KeyS'] ? 1 : 0);
    var side = (k['KeyD'] ? 1 : 0) - (k['KeyA'] ? 1 : 0);
    var sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);
    var mx = sy * fwd + cy * side;
    var mz = cy * fwd - sy * side;
    var ml = Math.hypot(mx, mz);
    p.intent.moveX = ml > 0 ? mx / ml : 0;
    p.intent.moveZ = ml > 0 ? mz / ml : 0;
    p.intent.wantCrouch = !!(k['ControlLeft'] || k['ControlRight'] || k['KeyC']);
    p.intent.wantWalk = !!(k['ShiftLeft'] || k['ShiftRight']);
    p.intent.wantJump = !!k['Space'];
    p.intent.wantUse = !!k['KeyE'];
    p.intent.wantFire = inp.fire && !p.selectedGrenade;
    p.intent.wantReload = p.intent.wantReload || !!k['KeyR'];
    if (p.intent.wantJump) k['Space'] = false; // edge-trigger consumed
  },

  /* ------------------------------ round logic ------------------------------ */
  startMatch: function (opts) {
    opts = opts || {};
    this.state = 'playing';
    this.paused = false;
    this.round.scoreT = 0; this.round.scoreCT = 0; this.round.num = 0;
    this.round.matchOver = false; this.round.lossStreakT = 0; this.round.lossStreakCT = 0;
    this.time = 0;
    for (var i = 0; i < this.actors.length; i++) {
      this.actors[i].money = 800;
      this.actors[i].kills = 0; this.actors[i].deaths = 0; this.actors[i].assists = 0;
      this.actors[i].armor = 0; this.actors[i].helmet = false;
    }
    this.corpses.length = 0;
    if (CS.Nades && CS.Nades.clear) this._safe('Nades.clear', function () { CS.Nades.clear(); });
    if (CS.Particles) CS.Particles.clear();
    if (CS.HUD && CS.HUD.setMenu) this._safe('HUD.setMenu', function () { CS.HUD.setMenu(null); });
    if (CS.HUD && CS.HUD.settings) this.difficulty = CS.HUD.settings.difficulty || this.difficulty;
    if (CS.AI && CS.AI.init) this._safe('AI.init', function () { CS.AI.init(this.difficulty); }, this);
    this.nextRound();
    this.requestLock();
  },

  nextRound: function () {
    var r = this.round;
    r.num++;
    r.phase = 'freeze';
    r.timer = 3.0;
    r.winner = null; r.reason = '';
    r.bombPlanted = false; r.bombTimer = 0;
    r.plantProgress = 0; r.defuseProgress = 0;
    this.bomb.planted = false;
    this.bomb.dropped = null;
    this.bomb.carrier = null;
    this.spectateId = null;
    this.deathCam = null;
    this.shakeAmount = 0;
    this.corpses.length = 0;
    if (CS.Nades && CS.Nades.clear) this._safe('Nades.clear', function () { CS.Nades.clear(); });
    if (CS.Particles) CS.Particles.clear();
    var self = this;
    for (var i = 0; i < this.actors.length; i++) this.spawnActor(this.actors[i]);
    // give bomb to a random T
    var ts = this.actors.filter(function (a) { return a.team === 'T'; });
    if (ts.length) {
      var carrier = ts[Math.floor(Math.random() * ts.length)];
      carrier.hasBomb = true;
      this.bomb.carrier = carrier;
    }
    // bots buy
    for (var b = 0; b < this.actors.length; b++) {
      if (this.actors[b].isBot) this.botBuy(this.actors[b]);
    }
    if (CS.AI && CS.AI.reset) this._safe('AI.reset', function () { CS.AI.reset(); });
    if (CS.HUD && CS.HUD.notify) CS.HUD.notify('ROUND ' + r.num + '  —  准备阶段');
    if (CS.Audio) CS.Audio.play('round_start', { volume: 0.7 });
  },

  updateRound: function (dt) {
    var r = this.round;
    if (r.phase === 'over') return;
    if (r.phase === 'freeze') {
      r.timer -= dt;
      // frozen actors
      for (var i = 0; i < this.actors.length; i++) this.actors[i].frozen = true;
      if (r.timer <= 0) {
        r.phase = 'live';
        r.timer = 115;
        for (var j = 0; j < this.actors.length; j++) this.actors[j].frozen = false;
        if (CS.HUD && CS.HUD.notify) CS.HUD.notify('');
      }
      return;
    }
    if (r.phase === 'live') {
      r.timer -= dt;
      if (r.timer <= 0) {
        if (r.bombPlanted) return; // bomb keeps clock alive
        this.endRound('CT', '时间到 — 反恐精英获胜');
        return;
      }
      if (!r.bombPlanted) {
        var tAlive = this.teamAlive('T'), ctAlive = this.teamAlive('CT');
        if (tAlive === 0 && ctAlive === 0) this.endRound('CT', '同归于尽');
        else if (tAlive === 0) this.endRound('CT', '恐怖分子被全部消灭');
        else if (ctAlive === 0) this.endRound('T', '反恐精英被全部消灭');
      }
      return;
    }
    if (r.phase === 'end') {
      r.timer -= dt;
      if (r.timer <= 0) {
        if (r.matchOver) { this.finishMatch(); }
        else this.nextRound();
      }
    }
  },

  endRound: function (winner, reason) {
    var r = this.round;
    if (r.phase === 'end' || r.matchOver) return;
    r.phase = 'end';
    r.timer = 5.0;
    r.winner = winner;
    r.reason = reason || '';
    if (winner === 'T') {
      r.scoreT++; r.lossStreakCT++; r.lossStreakT = 0;
      this.payTeam('T', 3250 + (r.bombPlanted ? 800 : 0));
      this.payTeam('CT', this.lossBonus(r.lossStreakCT));
    } else {
      r.scoreCT++; r.lossStreakT++; r.lossStreakCT = 0;
      this.payTeam('CT', 3250);
      this.payTeam('T', this.lossBonus(r.lossStreakT));
    }
    if (CS.HUD && CS.HUD.setResult) this._safe('HUD.setResult', function () { CS.HUD.setResult((winner === 'T' ? '恐怖分子获胜' : '反恐精英获胜') + '\n' + reason); });
    if (CS.Audio) CS.Audio.play(winner === (this.player ? this.player.team : 'CT') ? 'round_win' : 'round_lose', { volume: 0.8 });
    if (r.scoreT >= 16 || r.scoreCT >= 16) r.matchOver = true;
    if (this.player) this.player.intent.wantFire = false;
    for (var i = 0; i < this.actors.length; i++) {
      this.actors[i].frozen = true;
      this.actors[i].intent.moveX = 0; this.actors[i].intent.moveZ = 0;
      this.actors[i].intent.wantFire = false;
      this.actors[i].intent.wantUse = false;
    }
    this.input.fire = false;
  },

  lossBonus: function (streak) { return Math.min(3400, 1400 + (streak - 1) * 500); },

  payTeam: function (team, amount) {
    for (var i = 0; i < this.actors.length; i++) {
      if (this.actors[i].team === team) this.addMoney(this.actors[i], amount);
    }
  },

  finishMatch: function () {
    this.state = 'matchover';
    this.round.phase = 'over';
    var win = this.round.scoreCT > this.round.scoreT;
    if (CS.HUD && CS.HUD.setMenu) this._safe('HUD.setMenu', function () { CS.HUD.setMenu('matchEnd'); });
    if (CS.HUD && CS.HUD.setResult) this._safe('HUD.setResult', function () { CS.HUD.setResult((win ? '反恐精英' : '恐怖分子') + ' 赢得比赛\n' + this.round.scoreCT + ' : ' + this.round.scoreT); }, this);
    if (document.exitPointerLock) { try { document.exitPointerLock(); } catch (e) { } }
  },

  /* ------------------------------ actor update ------------------------------ */
  updateActor: function (a, dt) {
    if (!a.alive) { a.vel.x = 0; a.vel.z = 0; return; }
    // safety net: never leave a corpse walking around
    if (a.health <= 0) { this.killActor(a, null, { weaponName: '世界', hitPos: a.pos }); return; }
    // crouch / height
    var wantCrouch = !!a.intent.wantCrouch;
    if (!a.isBot && !a.intent.wantCrouch) wantCrouch = false;
    a.crouching = wantCrouch;
    a.targetHeight = wantCrouch ? 1.28 : 1.75;
    a.height += (a.targetHeight - a.height) * Math.min(1, dt * 12);
    a.eyeHeight = a.height - 0.13;

    // aim (bots set their own; player already updated)
    if (a.isBot) {
      a.yaw = CS.angWrap(a.intent.aimYaw === undefined ? a.yaw : a.intent.aimYaw);
      a.pitch = CS.clamp(a.intent.aimPitch === undefined ? a.pitch : a.intent.aimPitch, -1.5, 1.5);
    }

    // movement
    var wishX = a.intent.moveX || 0, wishZ = a.intent.moveZ || 0;
    var wl = Math.hypot(wishX, wishZ);
    if (wl > 1.001) { wishX /= wl; wishZ /= wl; wl = 1; }
    var speed = 5.1;
    if (a.crouching) speed = 2.15;
    else if (a.intent.wantWalk) speed = 2.55;
    if (a.frozen) { wishX = 0; wishZ = 0; }
    var targetVX = wishX * speed, targetVZ = wishZ * speed;
    if (a.onGround) {
      a.vel.x = CS.moveToward(a.vel.x, targetVX, 62 * dt);
      a.vel.z = CS.moveToward(a.vel.z, targetVZ, 62 * dt);
      if (!wishX && !wishZ) {
        var fr = Math.max(0, 1 - 11 * dt);
        a.vel.x *= fr; a.vel.z *= fr;
      }
    } else {
      a.vel.x += (targetVX - a.vel.x) * Math.min(1, 7 * dt);
      a.vel.z += (targetVZ - a.vel.z) * Math.min(1, 7 * dt);
    }
    // jump
    if (a.intent.wantJump && a.onGround && !a.frozen) {
      a.vel.y = 5.0;
      a.onGround = false;
      if (CS.Audio) CS.Audio.play('jump', { pos: a.pos, volume: a.isBot ? 0.3 : 0.6 });
    }
    a.intent.wantJump = false;
    a.vel.y -= 16.0 * dt;
    if (a.vel.y < -35) a.vel.y = -35;

    var wasGround = a.onGround;
    var r = CS.Collide.moveActor(a, a.vel.x * dt, a.vel.y * dt, a.vel.z * dt, 0.42);
    a.onGround = r.onGround;
    if (a.onGround && a.vel.y < 0) a.vel.y = 0;
    if (!wasGround && a.onGround) {
      if (CS.Audio) CS.Audio.play('land', { pos: a.pos, volume: a.isBot ? 0.25 : 0.5 });
    }
    // stuck safety
    if (a.pos.y < -20) { this.spawnActor(a); }

    // footsteps
    var hspeed = Math.hypot(a.vel.x, a.vel.z);
    a.walkCycle += hspeed * dt * 2.0;
    if (a.onGround && hspeed > 1.2) {
      a.footstepT -= dt;
      if (a.footstepT <= 0) {
        a.footstepT = a.intent.wantWalk || a.crouching ? 0.52 : 0.34;
        if (CS.Audio) CS.Audio.play('footstep', { pos: a.pos, volume: (a.intent.wantWalk || a.crouching) ? 0.18 : (a.isBot ? 0.3 : 0.5), rate: 0.9 + Math.random() * 0.25 });
      }
    }

    // grenade throw (AI intents or player edge)
    if (a.intent.wantGrenade && CS.Nades) {
      var gt = a.intent.wantGrenade;
      a.intent.wantGrenade = null;
      this._safe('Nades.aiThrow', function () {
        if (CS.Nades.select(a, gt)) CS.Nades.throwSelected(a, !!a.intent.grenadeUnderhand);
      });
    }

    // reload / switch / fire
    if (a.intent.wantReload) { a.intent.wantReload = false; if (CS.Weapons) CS.Weapons.tryReload(a); }
    if (a.intent.wantSlot) {
      var slot = a.intent.wantSlot; a.intent.wantSlot = null;
      if (CS.Weapons) { CS.Weapons.switchTo(a, slot); a.selectedGrenade = null; }
    }
    if (a.selectedGrenade && CS.Nades && !CS.Nades.hasSelected(a)) a.selectedGrenade = null;

    if (a.intent.wantFire && !a.selectedGrenade && !a.frozen) {
      if (CS.Weapons) this._safe('Weapons.tryFire', function () { CS.Weapons.tryFire(a); });
    }
    if (a.intent.wantFire && a.selectedGrenade && !a.isBot && CS.Nades && CS.Nades.hasSelected(a)) {
      // held fire on grenade: throw once (edge handled in onFirePressed); clear intent
      a.intent.wantFire = false;
    }
  },

  /* ------------------------------ firing / damage ------------------------------ */
  raycastActors: function (origin, dir, maxDist, ignoreId) {
    var best = null, bestT = maxDist === undefined ? 200 : maxDist;
    for (var i = 0; i < this.actors.length; i++) {
      var a = this.actors[i];
      if (!a.alive) continue;
      if (ignoreId && ignoreId.indexOf && ignoreId.indexOf(a.id) >= 0) continue;
      if (ignoreId === a.id) continue;
      var h = a.height;
      var headC = { x: a.pos.x, y: a.pos.y + h - 0.16, z: a.pos.z };
      var tHead = raySphere(origin, dir, headC, 0.21);
      if (tHead !== null && tHead < bestT) {
        bestT = tHead;
        best = { actor: a, headshot: true, dist: tHead, point: CS.vadd(origin, CS.vscale(dir, tHead)) };
      }
      // body: two stacked boxes (torso + legs) approximated as AABBs
      var torso = {
        min: { x: a.pos.x - 0.3, y: a.pos.y + h * 0.42, z: a.pos.z - 0.3 },
        max: { x: a.pos.x + 0.3, y: a.pos.y + h - 0.28, z: a.pos.z + 0.3 }
      };
      var legs = {
        min: { x: a.pos.x - 0.26, y: a.pos.y + 0.04, z: a.pos.z - 0.26 },
        max: { x: a.pos.x + 0.26, y: a.pos.y + h * 0.45, z: a.pos.z + 0.26 }
      };
      var tb = rayBox(origin, dir, torso, bestT);
      if (tb !== null && tb < bestT) {
        bestT = tb;
        best = { actor: a, headshot: false, dist: tb, point: CS.vadd(origin, CS.vscale(dir, tb)) };
      }
      var tl = rayBox(origin, dir, legs, bestT);
      if (tl !== null && tl < bestT) {
        bestT = tl;
        best = { actor: a, headshot: false, dist: tl, point: CS.vadd(origin, CS.vscale(dir, tl)) };
      }
    }
    return best;
  },

  raycastAll: function (origin, dir, maxDist, ignoreIds) {
    var world = CS.Collide.raycast(origin, dir, maxDist);
    var act = this.raycastActors(origin, dir, maxDist, ignoreIds);
    if (act && (!world.hit || act.dist < world.dist)) {
      return { type: 'actor', actor: act.actor, headshot: act.headshot, dist: act.dist, point: act.point, normal: { x: -dir.x, y: -dir.y, z: -dir.z } };
    }
    if (world.hit) {
      // bullets can shoot down decoys / grenades sitting on the wall point
      if (CS.Nades && CS.Nades.damageProjectileAt) this._safe('Nades.damageProjectileAt', function () { CS.Nades.damageProjectileAt(world.point, 0.3); });
      return { type: 'world', dist: world.dist, point: world.point, normal: world.normal, solid: world.solid };
    }
    return null;
  },

  damage: function (target, amount, opts) {
    opts = opts || {};
    if (!target || !target.alive) return 0;
    var attacker = opts.attacker;
    if (attacker && attacker !== target && attacker.team === target.team) return 0; // no friendly fire
    amount = Math.max(0, amount);

    // armor (armorPen from the weapon: 1 = ignores armor)
    if (!opts.isFire && target.armor > 0) {
      var ap = opts.armorPen === undefined ? 0.5 : CS.clamp(opts.armorPen, 0, 1);
      var absorbed = Math.min(target.armor, amount * 0.5 * (1 - ap));
      target.armor = Math.max(0, target.armor - absorbed * 0.5);
      amount -= absorbed;
    }
    var dmg = Math.min(amount, target.health);
    target.health -= amount;
    target.lastDamageTime = this.time;
    if (attacker) attacker.lastAttackerTime = this.time;
    var killed = target.health <= 0;
    if (killed) { target.health = 0; this.killActor(target, attacker, opts); }

    // feedback (never allowed to break the damage pipeline)
    try {
      if (target === this.player) {
        if (CS.HUD && CS.HUD.flash) this._safe('HUD.flash', function () { CS.HUD.flash(Math.min(0.55, 0.15 + amount / 160), [0.75, 0.03, 0.03]); });
        this.shakeAmount = Math.min(1.2, this.shakeAmount + amount / 90);
        if (CS.Audio) CS.Audio.play('hit_flesh', { volume: 0.5 });
      } else if (attacker === this.player) {
        if (CS.HUD && CS.HUD.hitmarker) this._safe('HUD.hitmarker', function () { CS.HUD.hitmarker(!!opts.headshot); });
        if (CS.Audio) CS.Audio.play(opts.headshot ? 'hit_head' : 'hit_flesh', { pos: target.pos, volume: 0.55 });
      } else {
        if (CS.Audio) CS.Audio.play(opts.headshot ? 'hit_head' : 'hit_flesh', { pos: target.pos, volume: 0.35 });
      }
      if (opts.hitPos && CS.Particles) {
        var dd = opts.dir || { x: 0, y: 1, z: 0 };
        CS.Particles.emit({
          pos: opts.hitPos, count: opts.isExplosion ? 2 : 5, dir: { x: -dd.x, y: 0.4, z: -dd.z },
          speed: 3, spread: 0.7, life: 0.4, size: 0.05, color: 0xa8131b, kind: 4, gravity: 6, drag: 2.2
        });
      }
    } catch (e) { this._safe('damage.feedback', function () { throw e; }); }

    if (!opts.deferTeamElim) this.checkTeamElim();
    return dmg;
  },

  killActor: function (target, attacker, opts) {
    if (!target.alive) return;
    target.alive = false;
    target.deaths++;
    target.deathTime = this.time;
    target.vel.x = target.vel.y = target.vel.z = 0;
    target.pitch = 0;
    this.corpses.push({ pos: CS.vclone(target.pos), yaw: target.yaw, team: target.team, until: this.time + 22 });
    if (target.hasBomb) {
      target.hasBomb = false;
      this.bomb.dropped = { pos: { x: target.pos.x, y: target.pos.y + 0.08, z: target.pos.z } };
      this.bomb.carrier = null;
      if (CS.HUD && CS.HUD.notify) CS.HUD.notify('炸弹掉落！');
    }
    if (attacker && attacker !== target) {
      attacker.kills++;
      var reward = 300;
      if (attacker.weapon && CS.Weapons && CS.Weapons.killRewardOf) reward = CS.Weapons.killRewardOf(attacker.weapon.id);
      else if (attacker.weapon && attacker.weapon.def && attacker.weapon.def.killReward) reward = attacker.weapon.def.killReward;
      this.addMoney(attacker, reward);
      this.feed(attacker, target, opts.weaponName || (attacker.weapon && attacker.weapon.def ? attacker.weapon.def.name : '?'), !!opts.headshot);
      if (attacker === this.player && CS.Audio) CS.Audio.play('kill_ding', { volume: 0.5 });
    } else {
      this.feed(null, target, opts.weaponName || '世界', false);
    }
    if (target === this.player) {
      this._spectateNext();
      this.deathCam = { pos: CS.vclone(this.player.pos), yaw: this.player.yaw, pitch: this.player.pitch };
      this.player.intent.wantFire = false;
      this.input.fire = false;
      if (CS.HUD && CS.HUD.notify) CS.HUD.notify('你已阵亡 — 观战中');
    }
    if (CS.Audio) CS.Audio.play('hit_head', { pos: target.pos, volume: 0.4 });
  },

  _spectateNext: function () {
    var alive = this.actors.filter(function (a) { return a.alive && a.team === 'CT' && a !== this.player; }, this);
    this.spectateId = alive.length ? alive[0].id : null;
  },

  checkTeamElim: function () {
    var r = this.round;
    if (r.phase !== 'live' || r.matchOver) return;
    // After planting, eliminating T does not neutralize the bomb.
    if (!r.bombPlanted && this.teamAlive('T') === 0) this.endRound('CT', '恐怖分子被全部消灭');
    else if (this.teamAlive('CT') === 0) this.endRound('T', '反恐精英被全部消灭');
  },

  applyExplosion: function (pos, opts) {
    opts = opts || {};
    var radius = opts.radius || 6, maxDmg = opts.damage || 90, attacker = opts.attacker;
    for (var i = 0; i < this.actors.length; i++) {
      var a = this.actors[i];
      if (!a.alive) continue;
      var d = CS.vdist(a.pos, pos);
      if (d > radius) continue;
      var eyeA = { x: a.pos.x, y: a.pos.y + a.eyeHeight, z: a.pos.z };
      var los = CS.Collide.segmentClear(eyeA, pos);
      var falloff = Math.pow(1 - d / radius, 1.35);
      var dmg = maxDmg * falloff * (los ? 1 : 0.45);
      if (dmg < 1) continue;
      this.damage(a, dmg, { attacker: attacker, weaponName: opts.weaponName || 'HE Grenade',
        isExplosion: true, dir: CS.vnorm(CS.vsub(a.pos, pos)), deferTeamElim: opts.deferTeamElim });
    }
    // shake by distance for player
    if (this.player) {
      var dp = CS.vdist(this.player.pos, pos);
      this.shakeAmount = Math.min(1.6, this.shakeAmount + Math.max(0, 1 - dp / 22) * 1.2);
    }
    if (CS.Audio) CS.Audio.play('explosion', { pos: pos, volume: 1 });
  },

  applyFlash: function (attacker, pos, opts) {
    opts = opts || {};
    var radius = opts.radius || 18, maxDur = opts.maxDuration || 3.4;
    for (var i = 0; i < this.actors.length; i++) {
      var a = this.actors[i];
      if (!a.alive) continue;
      var eye = { x: a.pos.x, y: a.pos.y + a.eyeHeight, z: a.pos.z };
      var d = CS.vdist(eye, pos);
      if (d > radius) continue;
      if (!CS.Collide.segmentClear(eye, pos)) continue;
      var toFlash = CS.vnorm(CS.vsub(pos, eye));
      var look = CS.dirFromAngles(a.yaw, a.pitch);
      var dot = CS.vdot(look, toFlash);
      var facing = CS.clamp((dot + 0.35) / 1.1, 0.12, 1);
      var distF = CS.clamp(1 - d / radius, 0.02, 1);
      var intensity = Math.pow(facing * distF, 0.7);
      var dur = maxDur * intensity;
      if (dur <= 0.05) continue;
      a.flashUntil = Math.max(a.flashUntil, this.time + dur);
      a.flashStrength = Math.max(a.flashStrength, intensity);
      a.flashDuration = Math.max(0.3, dur);
      if (a.isBot && CS.AI && CS.AI.onFlashed) this._safe('AI.onFlashed', function () { CS.AI.onFlashed(a, intensity); });
    }
  },

  /* ------------------------------ bomb ------------------------------ */
  updateBomb: function (dt) {
    var r = this.round;
    // pickup dropped bomb
    if (!r.bombPlanted && this.bomb.dropped) {
      for (var i = 0; i < this.actors.length; i++) {
        var a = this.actors[i];
        if (!a.alive || a.team !== 'T' || a.hasBomb) continue;
        if (CS.vdist(a.pos, this.bomb.dropped.pos) < 1.3) {
          a.hasBomb = true;
          this.bomb.dropped = null;
          this.bomb.carrier = a;
          if (CS.HUD && CS.HUD.notify) CS.HUD.notify('炸弹被拾取');
          break;
        }
      }
    }
    if (r.phase !== 'live') { if (CS.HUD) CS.HUD.hint(''); return; }

    /* ---- plant ---- */
    if (!r.bombPlanted) {
      var planter = null, site = null;
      for (var j = 0; j < this.actors.length; j++) {
        var p = this.actors[j];
        if (!p.alive || p.team !== 'T' || !p.hasBomb) continue;
        var st = this.actorSite(p);
        if (st && p.intent.wantUse && Math.hypot(p.vel.x, p.vel.z) < 1.2) { planter = p; site = st; break; }
      }
      if (planter) {
        r.plantProgress += dt / 3.2;
        if (planter === this.player && CS.HUD) CS.HUD.hint('正在安放炸弹... ' + Math.round(r.plantProgress * 100) + '%');
        if (CS.Audio) CS.Audio.play('bomb_plant', { pos: planter.pos, volume: 0.35 });
        if (r.plantProgress >= 1) {
          r.plantProgress = 0;
          planter.hasBomb = false;
          this.bomb.planted = true;
          this.bomb.pos = { x: planter.pos.x, y: planter.pos.y + 0.05, z: planter.pos.z };
          this.bomb.timer = 40;
          this.bomb.beep = 0;
          r.bombPlanted = true;
          r.bombTimer = 40;
          this.addMoney(planter, 300);
          this.payTeam('T', 800);
          if (CS.HUD && CS.HUD.notify) CS.HUD.notify('炸弹已安放！');
          if (CS.Audio) CS.Audio.play('bomb_planted', { pos: this.bomb.pos, volume: 1 });
        }
      } else { r.plantProgress = 0; }
    }

    /* ---- planted ---- */
    if (r.bombPlanted) {
      this.bomb.timer -= dt;
      r.bombTimer = this.bomb.timer;
      this.bomb.beep -= dt;
      if (this.bomb.beep <= 0) {
        this.bomb.beep = Math.max(0.12, this.bomb.timer / 40) * 1.15;
        if (CS.Audio) CS.Audio.play(this.bomb.timer < 12 ? 'bomb_beep_fast' : 'bomb_beep', { pos: this.bomb.pos, volume: 0.8 });
      }
      // defuse
      var def = null;
      for (var k = 0; k < this.actors.length; k++) {
        var c = this.actors[k];
        if (!c.alive || c.team !== 'CT') continue;
        if (CS.vdist(c.pos, this.bomb.pos) < 1.7 && c.intent.wantUse) { def = c; break; }
      }
      if (def) {
        var need = def.hasKit ? 5 : 10;
        r.defuseProgress += dt / need;
        if (def === this.player && CS.HUD) CS.HUD.hint('正在拆除炸弹... ' + Math.round(r.defuseProgress * 100) + '%');
        if (CS.Audio) CS.Audio.play('defuse_start', { pos: def.pos, volume: 0.12 });
        if (r.defuseProgress >= 1) {
          r.defuseProgress = 0;
          this.addMoney(def, 300);
          if (CS.Audio) CS.Audio.play('defuse_done', { pos: def.pos, volume: 1 });
          this.endRound('CT', '炸弹已拆除');
          return;
        }
      } else { r.defuseProgress = 0; }
      if (this.bomb.timer <= 0) {
        // The blast, not a casualty from it, decides this round.
        this.applyExplosion(this.bomb.pos, { radius: 12, damage: 220, attacker: this.bomb.planter || null,
          weaponName: 'C4', deferTeamElim: true });
        this.endRound('T', '炸弹爆炸');
        return;
      }
    }
    if (CS.HUD && CS.HUD.hint && r.defuseProgress <= 0 && r.plantProgress <= 0) {
      var pl = this.player;
      if (pl && pl.alive) {
        if (r.bombPlanted && pl.team === 'CT' && CS.vdist(pl.pos, this.bomb.pos) < 1.7) {
          CS.HUD.hint(pl.hasKit ? '按住 E 拆除炸弹 (5s)' : '按住 E 拆除炸弹 (10s) — 买拆弹器更快');
        } else if (!r.bombPlanted) {
          var near = this.actorSite(pl);
          if (pl.hasBomb && near) CS.HUD.hint('按住 E 安放炸弹');
          else CS.HUD.hint('');
        } else CS.HUD.hint('');
      }
    }
  },

  actorSite: function (a) {
    var sites = CS.MAP.sites || {};
    for (var key in sites) {
      var s = sites[key];
      var d = CS.hypot2(a.pos.x - s.center.x, a.pos.z - s.center.z);
      if (d <= (s.plantRadius || 4.5)) return key;
    }
    return null;
  },

  plantBomb: function (a) { },
  defuseBomb: function (a) { },
  bombInfo: function () {
    return { planted: this.round.bombPlanted, timer: this.round.bombTimer, pos: this.bomb.pos, carrier: this.bomb.carrier, dropped: this.bomb.dropped };
  },

  /* ------------------------------ economy / buy ------------------------------ */
  addMoney: function (a, amount) {
    if (!a) return;
    a.money = Math.max(0, Math.min(16000, a.money + amount));
  },

  canBuy: function (a) {
    var r = this.round;
    if (!a || !a.alive) return false;
    if (r.phase === 'freeze') return this.inBuyZone(a);
    if (r.phase === 'live' && r.timer > 95) return this.inBuyZone(a);
    return false;
  },

  inBuyZone: function (a) {
    var z = CS.MAP.buyzones && CS.MAP.buyzones[a.team];
    if (!z) return true;
    return CS.hypot2(a.pos.x - z.center.x, a.pos.z - z.center.z) <= (z.radius || 9);
  },

  buy: function (a, itemId) {
    if (!a) return { ok: false, msg: '无效玩家' };
    if (!this.canBuy(a)) return { ok: false, msg: '现在不能购买' };
    var price = 0, W = CS.Weapons, N = CS.Nades;

    if (W && W.DEFS && W.DEFS[itemId]) {
      var def = W.DEFS[itemId];
      if (def.slot === 'knife') return { ok: false, msg: '刀不需要购买' };
      if (def.team && def.team !== a.team) return { ok: false, msg: '你的阵营无法购买该武器' };
      price = def.price || 0;
      if (a.money < price) return { ok: false, msg: '资金不足 ($' + price + ')' };
      this.addMoney(a, -price);
      if (W.give) W.give(a, itemId, { fullAmmo: true });
      a.selectedGrenade = null;
      if (CS.Audio) CS.Audio.play('buy_click', { volume: 0.6 });
      return { ok: true, msg: '已购买 ' + def.name };
    }
    if (itemId === 'armor' || itemId === 'armor_helmet') {
      var full = itemId === 'armor_helmet';
      price = full ? 1000 : 650;
      if (a.armor >= 100 && (!full || a.helmet)) return { ok: false, msg: '已拥有护甲' };
      if (a.money < price) return { ok: false, msg: '资金不足 ($' + price + ')' };
      this.addMoney(a, -price);
      a.armor = 100;
      if (full) a.helmet = true;
      if (CS.Audio) CS.Audio.play('buy_click', { volume: 0.6 });
      return { ok: true, msg: '已购买 ' + (full ? '护甲+头盔' : '护甲') };
    }
    if (itemId === 'kit') {
      if (a.team !== 'CT') return { ok: false, msg: '仅反恐精英可购买' };
      price = 400;
      if (a.hasKit) return { ok: false, msg: '已拥有拆弹器' };
    } else if (N && N.PRICES && N.PRICES[itemId] !== undefined) {
      price = N.PRICES[itemId];
      var total = 0;
      for (var g in a.grenades) total += a.grenades[g];
      if (total >= 4) return { ok: false, msg: '投掷物已达上限' };
    } else {
      return { ok: false, msg: '未知物品' };
    }
    if (a.money < price) return { ok: false, msg: '资金不足 ($' + price + ')' };
    this.addMoney(a, -price);
    if (itemId === 'kit') a.hasKit = true;
    else if (N && N.give) N.give(a, itemId, 1);
    if (CS.Audio) CS.Audio.play('buy_click', { volume: 0.6 });
    return { ok: true, msg: '已购买' };
  },

  botBuy: function (a) {
    var r = this.round;
    // free loadout inside freeze: buy best affordable rifle + armor + nades
    var rifle = a.team === 'T' ? 'ak47' : 'm4a4';
    var smg = a.team === 'T' ? 'mac10' : 'mp9';
    var want = [];
    var budget = a.money;
    if (budget >= 3100) { want.push(rifle); budget -= (CS.Weapons.DEFS[rifle] ? CS.Weapons.DEFS[rifle].price : 2700); }
    else if (budget >= 1250) { want.push(smg); budget -= 1050; }
    else if (budget >= 700) { want.push('p250'); budget -= 300; }
    if (budget >= 1000 && want.length) { want.push('armor_helmet'); budget -= 1000; }
    else if (budget >= 650 && want.length) { want.push('armor'); budget -= 650; }
    if (budget >= 300 && Math.random() < 0.6) want.push(Math.random() < 0.5 ? 'smoke' : 'he');
    if (budget >= 200 && Math.random() < 0.5) want.push('flash');
    // apply directly (bypass buy-zone/time checks for bots)
    for (var i = 0; i < want.length; i++) {
      var item = want[i];
      if (CS.Weapons.DEFS[item]) {
        var d = CS.Weapons.DEFS[item];
        if (a.money < d.price) continue;
        this.addMoney(a, -d.price);
        CS.Weapons.give(a, item, { fullAmmo: true });
      } else if (item === 'armor') { if (a.money >= 650) { this.addMoney(a, -650); a.armor = 100; } }
      else if (item === 'armor_helmet') { if (a.money >= 1000) { this.addMoney(a, -1000); a.armor = 100; a.helmet = true; } }
      else if (CS.Nades && CS.Nades.PRICES && CS.Nades.PRICES[item] !== undefined) {
        if (a.money >= CS.Nades.PRICES[item]) { this.addMoney(a, -CS.Nades.PRICES[item]); CS.Nades.give(a, item, 1); }
      }
    }
    if (a.team === 'CT' && a.money >= 400 && Math.random() < 0.6) { a.hasKit = true; a.money -= 400; }
  },

  /* ------------------------------ helpers ------------------------------ */
  setWeapon: function (a, id) { if (CS.Weapons) CS.Weapons.give(a, id, { fullAmmo: true }); },
  reload: function (a) { if (a && CS.Weapons) CS.Weapons.tryReload(a); },
  pickupGrenade: function (a, type) { if (a && CS.Nades) CS.Nades.give(a, type, 1); },
  shake: function (amount) { this.shakeAmount = Math.min(2.0, Math.max(this.shakeAmount, amount)); },
  hint: function (a, text) { if (a === this.player && CS.HUD) CS.HUD.hint(text || ''); },
  teamAlive: function (team) {
    var n = 0;
    for (var i = 0; i < this.actors.length; i++) if (this.actors[i].team === team && this.actors[i].alive) n++;
    return n;
  },
  onWeaponFired: function (actor, def) {
    actor.lastShotTime = this.time;
    if (actor === this.player) this.shakeAmount = Math.min(2, this.shakeAmount + (def.kickShake === undefined ? 0.18 : def.kickShake));
  },
  feed: function (k, v, weaponName, hs) { if (CS.HUD) CS.HUD.killfeed(k, v, weaponName, hs); },
  notify: function (text) { if (CS.HUD) CS.HUD.notify(text); },

  pause: function () {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this._pausingSelf = true;
    if (document.exitPointerLock) { try { document.exitPointerLock(); } catch (e) { } }
    this._pausingSelf = false;
    if (CS.HUD && CS.HUD.setMenu) this._safe('HUD.setMenu', function () { CS.HUD.setMenu('pause'); });
    if (document.getElementById('view') && document.getElementById('view').style) document.getElementById('view').style.cursor = 'default';
  },
  resume: function () {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    if (CS.HUD && CS.HUD.setMenu) this._safe('HUD.setMenu', function () { CS.HUD.setMenu(null); });
    var el = document.getElementById('view');
    if (el && el.style) el.style.cursor = 'none';
    this.requestLock();
  },

  toMenu: function () {
    this.state = 'menu';
    this.round.phase = 'freeze';
    if (document.exitPointerLock) { try { document.exitPointerLock(); } catch (e) { } }
    if (CS.HUD && CS.HUD.setMenu) this._safe('HUD.setMenu', function () { CS.HUD.setMenu('main'); });
    var el = document.getElementById('view');
    if (el && el.style) el.style.cursor = 'default';
  },

  restart: function () { this.startMatch(); },
  togglePause: function () {
    if (this.state === 'playing') { this.pause(); return true; }
    if (this.state === 'paused') { this.resume(); return false; }
    return false;
  },
  toggleMute: function () {
    this.muted = !this.muted;
    if (CS.Audio && CS.Audio.setMuted) CS.Audio.setMuted(this.muted);
    if (CS.HUD && CS.HUD.notify) CS.HUD.notify(this.muted ? '静音' : '声音开启');
  },
  cyclePixelScale: function () {
    var scales = [2, 3, 4, 5, 6];
    var i = scales.indexOf(this._pixelScale);
    var next = scales[(i + 1) % scales.length];
    this._pixelScale = next;
    CS.Engine.setPixelScale(next);
    if (CS.HUD && CS.HUD.settings) CS.HUD.settings.pixelScale = next;
    if (CS.HUD && CS.HUD.notify) CS.HUD.notify('像素缩放 x' + next);
  },

  /* ------------------------------ corpses ------------------------------ */
  updateCorpses: function () {
    var n = this.time;
    for (var i = this.corpses.length - 1; i >= 0; i--) if (this.corpses[i].until < n) this.corpses.splice(i, 1);
  },

  /* ------------------------------ camera ------------------------------ */
  getCamera: function () {
    if (this.debugCam) {
      var dc = this.debugCam;
      return { pos: { x: dc.x, y: dc.y, z: dc.z }, yaw: dc.yaw, pitch: dc.pitch, fov: 90 };
    }
    var p = this.player;
    if (!p) return { pos: { x: 0, y: 5, z: 0 }, yaw: 0, pitch: 0, fov: 90 };
    var cam = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, fov: 90 };
    if (p.alive) {
      cam.pos.x = p.pos.x; cam.pos.y = p.pos.y + p.eyeHeight; cam.pos.z = p.pos.z;
      cam.yaw = p.yaw; cam.pitch = p.pitch;
      cam.fov = (CS.Weapons && CS.Weapons.viewFov) ? CS.Weapons.viewFov(p) : 90;
      // small view bob
      var sp = Math.hypot(p.vel.x, p.vel.z);
      if (p.onGround && sp > 0.6) {
        cam.pos.y += Math.sin(p.walkCycle * 2) * 0.012 * Math.min(1, sp / 5);
      }
    } else {
      var spec = null;
      if (this.spectateId !== null) {
        for (var i = 0; i < this.actors.length; i++) if (this.actors[i].id === this.spectateId && this.actors[i].alive) spec = this.actors[i];
      }
      if (!spec) {
        for (var j = 0; j < this.actors.length; j++) if (this.actors[j].alive && this.actors[j].team === 'CT') { spec = this.actors[j]; break; }
      }
      if (spec) {
        cam.pos.x = spec.pos.x; cam.pos.y = spec.pos.y + spec.eyeHeight; cam.pos.z = spec.pos.z;
        cam.yaw = spec.yaw; cam.pitch = spec.pitch;
        cam.fov = 90;
      } else if (this.deathCam) {
        cam.pos.x = this.deathCam.pos.x; cam.pos.y = this.deathCam.pos.y + 1.62; cam.pos.z = this.deathCam.pos.z;
        cam.yaw = this.deathCam.yaw; cam.pitch = this.deathCam.pitch;
      }
    }
    // shake
    if (this.shakeAmount > 0.001) {
      cam.yaw += (Math.random() - 0.5) * this.shakeAmount * 0.02;
      cam.pitch += (Math.random() - 0.5) * this.shakeAmount * 0.02;
    }
    return cam;
  },

  renderMenuBackground: function (dt) {
    var cam = this.getCamera();
    if (!cam || !cam.pos) cam = { pos: { x: 0, y: 6, z: -20 }, yaw: 0, pitch: 0, fov: 90 };
    var t = this.time;
    CS.Engine.setCamera({ x: 0, y: 14 + Math.sin(t * 0.2) * 1.5, z: -26 }, t * 0.06, -0.28, 88);
    CS.Engine.beginFrame();
    CS.Engine.drawWorld();
    var E = CS.Engine, eye = E.eye;
    var far = 30;
    E.drawBox(eye.x + Math.sin(t * 0.6) * far, eye.y - 2, eye.z + Math.cos(t * 0.6) * far, 2, 2, 2, 0xd8a24a, { emissive: true });
    CS.Engine.endFrame(0);
  },

  /* ------------------------------ render ------------------------------ */
  render: function (dt) {
    if (this._suppressRender) return;
    var cam = this.getCamera();
    var E = CS.Engine;
    E.setCamera(cam.pos, cam.yaw, cam.pitch, cam.fov);
    E.beginFrame();

    if (!this.debugNoWorld) E.drawWorld();

    if (!this.debugNoActors) this.drawActors();
    this.drawBomb();
    this.drawCorpses();

    if (CS.Nades) this._safe('Nades.draw', function () { CS.Nades.draw(); });
    if (CS.Particles) CS.Particles.draw(E);
    // translucent effects must be drawn WHILE the world depth buffer still exists,
    // otherwise smoke / C4 beacon / tracers would render through walls
    if (E.flushTransparent) E.flushTransparent();

    // viewmodel
    var p = this.player;
    if (p && p.alive && !this.debugNoViewmodel) {
      E.beginViewmodel();
      if (p.selectedGrenade && CS.Nades && CS.Nades.drawViewmodel) this._safe('Nades.drawViewmodel', function () { CS.Nades.drawViewmodel(); });
      else if (CS.Weapons) this._safe('Weapons.drawViewmodel', function () { CS.Weapons.drawViewmodel(); });
      E.endViewmodel();
    }

    // flash overlay amount
    var flash = 0;
    if (p && p.flashUntil > this.time) {
      var remain = p.flashUntil - this.time;
      flash = Math.min(1, p.flashStrength * Math.min(1, remain / Math.max(0.25, p.flashDuration * 0.55)));
      // fade in first 60ms then hold
      if (remain > p.flashDuration - 0.04) flash = Math.min(1, p.flashStrength * (p.flashDuration - remain) / 0.04);
      if (CS.HUD && CS.HUD.flash) this._safe('HUD.flash', function () { CS.HUD.flash(flash * 0.92, [1, 1, 1]); });
    }
    E.endFrame(flash, [1, 1, 1]);
  },

  drawActors: function () {
    var E = CS.Engine;
    for (var i = 0; i < this.actors.length; i++) {
      var a = this.actors[i];
      if (!a.alive) continue;
      if (a === this.player && this.player.alive && this.state === 'playing') continue; // no self model in FP
      var dx = a.pos.x - E.eye.x, dy = a.pos.y - E.eye.y, dz = a.pos.z - E.eye.z;
      if (dx * dx + dy * dy + dz * dz > 90 * 90) continue;
      this.drawActorModel(a, E);
    }
  },

  drawActorModel: function (a, E) {
    var t = a.team === 'T';
    // high-contrast silhouettes so enemies read clearly at distance / low resolution
    var shirt = t ? 0x4a3a26 : 0x2f4661;
    var shirt2 = t ? 0x2a2118 : 0x1d2a3a;
    var pants = t ? 0x241e17 : 0x181e26;
    var skin = 0xc09268;
    var accent = t ? 0xe8b04a : 0x7fc0ee;
    var y = a.pos.y, yaw = a.yaw;
    var crouch = CS.clamp((1.75 - a.height) / 0.47, 0, 1);
    var scaleY = a.height / 1.75;
    var swing = Math.sin(a.walkCycle) * 0.13 * CS.clamp(Math.hypot(a.vel.x, a.vel.z) / 5, 0, 1);
    var fx = Math.sin(yaw) * 0.35, fz = Math.cos(yaw) * 0.35;
    // tight dark backing on torso + head only: gives a readable 1-2px silhouette rim
    // without the "black coffin" look of a big outline box
    var eyeE = E.eye;
    var bdx = a.pos.x - eyeE.x, bdz = a.pos.z - eyeE.z;
    var bl = Math.hypot(bdx, bdz) || 1;
    var bx0 = a.pos.x + (bdx / bl) * 0.16, bz0 = a.pos.z + (bdz / bl) * 0.16;
    E.drawBox(bx0, y + 1.12 * scaleY, bz0, 0.60, 0.70 * scaleY, 0.38, 0x111114, { rotY: yaw });
    E.drawBox(bx0, y + 1.56 * scaleY, bz0, 0.32, 0.32, 0.30, 0x111114, { rotY: yaw });

    // legs
    E.drawBox(a.pos.x + Math.cos(yaw) * 0.11, y + 0.4 * scaleY, a.pos.z - Math.sin(yaw) * 0.11,
      0.17, 0.78 * scaleY, 0.2, pants, { rotY: yaw, rotX: swing });
    E.drawBox(a.pos.x - Math.cos(yaw) * 0.11, y + 0.4 * scaleY, a.pos.z + Math.sin(yaw) * 0.11,
      0.17, 0.78 * scaleY, 0.2, pants, { rotY: yaw, rotX: -swing });
    // torso
    E.drawBox(a.pos.x, y + 1.12 * scaleY, a.pos.z, 0.52, 0.62 * scaleY, 0.32, shirt, { rotY: yaw });
    // vest
    E.drawBox(a.pos.x, y + 1.2 * scaleY, a.pos.z, 0.46, 0.34 * scaleY, 0.36, shirt2, { rotY: yaw });
    // head + helmet
    E.drawBox(a.pos.x, y + 1.56 * scaleY, a.pos.z, 0.26, 0.26, 0.26, skin, { rotY: yaw });
    E.drawBox(a.pos.x, y + 1.66 * scaleY, a.pos.z, 0.3, 0.12, 0.3, accent, { rotY: yaw });
    // arms + weapon
    E.drawBox(a.pos.x + Math.cos(yaw) * 0.33 - fx * 0.2, y + 1.18 * scaleY, a.pos.z - Math.sin(yaw) * 0.33 - fz * 0.2,
      0.14, 0.52 * scaleY, 0.14, shirt, { rotY: yaw });
    E.drawBox(a.pos.x - Math.cos(yaw) * 0.33 - fx * 0.2, y + 1.18 * scaleY, a.pos.z + Math.sin(yaw) * 0.33 - fz * 0.2,
      0.14, 0.52 * scaleY, 0.14, shirt, { rotY: yaw });
    var wdef = a.weapon && a.weapon.def;
    var wLong = wdef ? (wdef.slot === 'knife' ? 0.22 : 0.62) : 0.5;
    E.drawBox(a.pos.x + fx, y + 1.2 * scaleY, a.pos.z + fz, 0.1, 0.12, wLong, 0x2b2b2e, { rotY: yaw });
    // name/health bar for teammates when close? HUD handles.
  },

  drawBomb: function () {
    var E = CS.Engine, b = this.bomb;
    var pos = null, blink = false;
    if (this.round.bombPlanted) { pos = b.pos; blink = true; }
    else if (b.dropped) { pos = b.dropped.pos; blink = true; }
    if (!pos) return;
    E.drawBox(pos.x, pos.y + 0.12, pos.z, 0.34, 0.22, 0.24, 0x33322c, { rotY: 0.4 });
    E.drawBox(pos.x, pos.y + 0.2, pos.z + 0.02, 0.16, 0.06, 0.16, 0x1b1b1b);
    if (blink && Math.floor(this.time * (this.round.bombPlanted && this.bomb.timer < 12 ? 8 : 2)) % 2 === 0) {
      E.drawBox(pos.x, pos.y + 0.26, pos.z, 0.08, 0.06, 0.08, this.round.bombPlanted ? 0xff3b2f : 0xffd24a, { emissive: true });
      E.drawBillboard({ x: pos.x, y: pos.y + 0.34, z: pos.z }, 0.7, 0.7, this.round.bombPlanted ? 0xff3b2f : 0xffd24a, 0.5, 3, true);
    }
  },

  drawCorpses: function () {
    var E = CS.Engine;
    for (var i = 0; i < this.corpses.length; i++) {
      var c = this.corpses[i];
      var fade = CS.clamp((c.until - this.time) / 4, 0, 1);
      var t = c.team === 'T';
      E.drawBox(c.pos.x, c.pos.y + 0.12, c.pos.z, 0.55, 0.2, 0.9, t ? 0x6a5230 : 0x33465c, { rotY: c.yaw, alpha: fade });
      E.drawBox(c.pos.x + Math.sin(c.yaw) * 0.45, c.pos.y + 0.14, c.pos.z + Math.cos(c.yaw) * 0.45, 0.28, 0.2, 0.28, 0xc09268, { alpha: fade });
    }
  }
};

/* ------------------------------ local ray helpers ------------------------------ */
function raySphere(o, d, c, r) {
  var ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z;
  var b = ox * d.x + oy * d.y + oz * d.z;
  var cc = ox * ox + oy * oy + oz * oz - r * r;
  var disc = b * b - cc;
  if (disc < 0) return null;
  var t = -b - Math.sqrt(disc);
  return t > 0.02 ? t : null;
}
function rayBox(o, d, b, maxT) {
  var tmin = 0.02, tmax = maxT === undefined ? 200 : maxT;
  for (var ax = 0; ax < 3; ax++) {
    var oa = ax === 0 ? o.x : (ax === 1 ? o.y : o.z);
    var da = ax === 0 ? d.x : (ax === 1 ? d.y : d.z);
    var mn = ax === 0 ? b.min.x : (ax === 1 ? b.min.y : b.min.z);
    var mx = ax === 0 ? b.max.x : (ax === 1 ? b.max.y : b.max.z);
    if (Math.abs(da) < 1e-8) { if (oa < mn || oa > mx) return null; continue; }
    var t1 = (mn - oa) / da, t2 = (mx - oa) / da;
    if (t1 > t2) { var tt = t1; t1 = t2; t2 = tt; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  return tmin;
}

})(window.CS);
