/* =========================================================================
   audio.js — fully synthesized WebAudio SFX for de_inferno_pixel
   Owner: AUDIO.  Zero dependencies / zero asset files / classic script.
   Public API (CONTRACT.md §10):
     CS.Audio.init()                       — create ctx + master + limiter + reverb
     CS.Audio.play(name, opts)             — opts {pos, volume, rate, pan}
     CS.Audio.setVolume(v) / getVolume()
     CS.Audio.ambience(on) / stopAll()
   Extras: setMuted(bool), stats {played,active}, smokeHissStart/Stop().
   Every sound is synthesized at runtime: white-noise bursts + biquad filter
   envelopes + pitch-swept oscillators + sine thumps.  One shared convolver
   reverb (generated 0.25 s impulse) on a send bus.  Voice capped at 24.
   Nothing in here may ever throw into the game loop.
   ========================================================================= */
(function (CS) {
'use strict';
if (!CS) return;

var MAX_VOICES = 24;
var MAX_DIST = 45;
var DEFAULT_VOLUME = 0.7;

/* ---------------- tiny local helpers (never rely on core.js) -------------- */
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function isNum(v) { return typeof v === 'number' && isFinite(v); }
function later(fn, ms) {
  try {
    if (typeof setTimeout === 'function') return setTimeout(fn, Math.max(0, ms | 0));
  } catch (e) { /* ignore */ }
  return 0;
}
function cancelLater(id) {
  try { if (id && typeof clearTimeout === 'function') clearTimeout(id); } catch (e) { /* ignore */ }
}

/* ---------------- module state ---------------- */
var voices = [];          // live one-shot voices (oldest first)
var lastPlay = {};        // per-name last trigger time (voice spam guard)
var noiseBuf = null;      // shared 2 s white-noise buffer
var sfxBus = null;        // dry bus -> master
var reverbSend = null;    // send bus -> convolver
var hiss = null;          // looping smoke hiss voice
var ambienceNodes = null; // low wind/drone loop
var gestureHooked = false;

var A = CS.Audio = {
  ctx: null,
  master: null,
  limiter: null,
  reverb: null,
  ready: false,
  muted: false,
  volume: DEFAULT_VOLUME,
  stats: { played: 0, active: 0 },
  _ambienceWanted: false,
  _lastError: null,

  init: function () { return doInit(this); },
  play: function (name, opts) { return doPlay(this, name, opts); },
  setVolume: function (v) { doSetVolume(this, v); },
  getVolume: function () { return this.volume; },
  setMuted: function (m) { doSetMuted(this, !!m); },
  ambience: function (on) { doAmbience(this, !!on); },
  stopAll: function () { doStopAll(); },
  smokeHissStart: function () { startHiss(); },
  smokeHissStop: function () { stopHiss(true); }
};

/* =========================================================================
   GRAPH CONSTRUCTION
   ========================================================================= */
function makeNoiseBuffer(ctx) {
  var sr = isNum(ctx.sampleRate) ? ctx.sampleRate : 44100;
  var len = Math.max(1, Math.floor(sr * 2));
  var buf = ctx.createBuffer(2, len, sr);
  for (var c = 0; c < 2; c++) {
    var d = buf.getChannelData(c);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }
  return buf;
}

function makeImpulse(ctx) {
  var sr = isNum(ctx.sampleRate) ? ctx.sampleRate : 44100;
  var len = Math.max(1, Math.floor(sr * 0.25));
  var buf = ctx.createBuffer(2, len, sr);
  for (var c = 0; c < 2; c++) {
    var d = buf.getChannelData(c);
    var prev = 0;
    for (var i = 0; i < len; i++) {
      var t = i / len;
      var decay = Math.pow(1 - t, 2.6);
      prev = prev * 0.6 + (Math.random() * 2 - 1) * 0.4; // one-pole darkening
      d[i] = prev * decay;
    }
  }
  return buf;
}

function resumeCtx(ctx) {
  try {
    if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      var p = ctx.resume();
      if (p && typeof p.catch === 'function') p.catch(function () { /* blocked until gesture */ });
    }
  } catch (e) { /* ignore */ }
}

function installGestureResume() {
  if (gestureHooked) return;
  if (typeof document === 'undefined' || !document.addEventListener) return;
  var fn = function () { try { if (A.ctx) resumeCtx(A.ctx); } catch (e) { /* ignore */ } };
  try {
    document.addEventListener('pointerdown', fn);
    document.addEventListener('keydown', fn);
    gestureHooked = true;
  } catch (e) { /* ignore */ }
}

function doInit(self) {
  if (self.ctx) { resumeCtx(self.ctx); return self; }
  try {
    var W = (typeof window !== 'undefined') ? window : {};
    var AC = W.AudioContext || W.webkitAudioContext;
    if (!AC) return self;
    resetVoiceState();          /* drop stale voices/timers from a dead ctx */
    var ctx = null;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e0) { ctx = new AC(); }
    if (!ctx) return self;
    self.ctx = ctx;

    /* master -> limiter -> destination */
    var master = ctx.createGain();
    master.gain.value = self.muted ? 0 : clamp(self.volume, 0, 1);
    self.master = master;

    var limiter = ctx.createDynamicsCompressor();
    try {
      limiter.threshold.value = -10;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.18;
    } catch (eL) { /* ignore */ }
    self.limiter = limiter;
    master.connect(limiter);
    limiter.connect(ctx.destination);

    /* dry SFX bus */
    sfxBus = ctx.createGain();
    sfxBus.gain.value = 1;
    sfxBus.connect(master);

    /* one shared convolution reverb on a send bus */
    reverbSend = ctx.createGain();
    reverbSend.gain.value = 1;
    var conv = ctx.createConvolver();
    conv.buffer = makeImpulse(ctx);
    var ret = ctx.createGain();
    ret.gain.value = 0.5;
    reverbSend.connect(conv);
    conv.connect(ret);
    ret.connect(master);
    self.reverb = conv;

    noiseBuf = makeNoiseBuffer(ctx);

    self.ready = true;
    resumeCtx(ctx);
    installGestureResume();
    if (self.muted) master.gain.value = 0;
    if (self._ambienceWanted) startAmbience();
  } catch (err) {
    self._lastError = String(err && err.message || err);
    self.ctx = null;
    self.ready = false;
  }
  return self;
}

/* =========================================================================
   PARAM / ENVELOPE HELPERS (all guarded — never throw)
   ========================================================================= */
function setAt(param, v, t) {
  try { param.setValueAtTime(Math.max(0.0001, v), t); } catch (e) { /* ignore */ }
}
function expTo(param, v, t) {
  try { param.exponentialRampToValueAtTime(Math.max(0.0001, v), t); } catch (e) { /* ignore */ }
}

/* short percussive envelope: silence -> peak (attack) -> silence (decay) */
function makeEnv(param, t0, attack, peak, decay) {
  var a = Math.max(0.0006, attack || 0.001);
  var d = Math.max(0.002, decay || 0.05);
  peak = Math.max(0.0002, peak || 0.2);
  try {
    param.cancelScheduledValues(t0);
    param.setValueAtTime(0.0001, t0);
    param.exponentialRampToValueAtTime(peak, t0 + a);
    param.exponentialRampToValueAtTime(0.0001, t0 + a + d);
  } catch (e) { /* ignore */ }
}

/* =========================================================================
   PER-VOICE SYNTH WRAPPER
   All times are in "sound time" (rate = 1); the wrapper scales by 1/rate.
   ========================================================================= */
function makeSynth(v) {
  var S = {
    v: v,
    t0: v.t0,
    rate: v.rate || 1,
    dur: 0.06
  };
  S.at = function (off) { return S.t0 + (off || 0) / S.rate; };
  S.mark = function (d) { if (d > S.dur) S.dur = d; };

  /* filtered noise burst; opts:
     {filter, freq, freqEnd, sweep, q, gain, attack, decay, rate, loop, pan?} */
  S.noise = function (off, dur, o) {
    o = o || {};
    var ctx = A.ctx;
    if (!ctx || !noiseBuf) return;
    var t = S.at(off);
    var rd = Math.max(0.006, dur / S.rate);
    try {
      var src = ctx.createBufferSource();
      src.buffer = noiseBuf;
      src.playbackRate.value = clamp((o.rate == null ? 1 : o.rate) * S.rate, 0.1, 8);
      var f = ctx.createBiquadFilter();
      f.type = o.filter || 'bandpass';
      var f0 = Math.max(10, (o.freq == null ? 1000 : o.freq) * S.rate);
      setAt(f.frequency, f0, t);
      if (o.freqEnd) {
        expTo(f.frequency, Math.max(10, o.freqEnd * S.rate), t + rd * clamp(o.sweep == null ? 1 : o.sweep, 0.01, 1));
      }
      f.Q.value = o.q == null ? 1 : o.q;
      var g = ctx.createGain();
      makeEnv(g.gain, t,
        (o.attack == null ? 0.001 : o.attack) / S.rate,
        o.gain == null ? 0.4 : o.gain,
        (o.decay == null ? dur : o.decay) / S.rate);
      src.connect(f);
      f.connect(g);
      g.connect(v.out);
      if (o.loop) {
        src.loop = true;
        try { src.start(t, Math.random() * 0.3); } catch (e1) { try { src.start(t); } catch (e2) { } }
      } else {
        try { src.start(t, Math.random() * 0.3, rd + 0.03); } catch (e1) { try { src.start(t); } catch (e2) { } }
      }
      try { src.stop(t + rd + 0.03); } catch (eS) { /* ignore */ }
      v.srcs.push(src);
      v.nodes.push(f, g);
      S.mark(off + dur);
    } catch (e) { /* ignore one layer */ }
  };

  /* oscillator with optional pitch sweep; opts:
     {type, freq, freqEnd, sweep, detune, gain, attack, decay} */
  S.osc = function (off, dur, o) {
    o = o || {};
    var ctx = A.ctx;
    if (!ctx) return;
    var t = S.at(off);
    var rd = Math.max(0.006, dur / S.rate);
    try {
      var src = ctx.createOscillator();
      src.type = o.type || 'sine';
      var f0 = Math.max(20, (o.freq == null ? 440 : o.freq) * S.rate);
      setAt(src.frequency, f0, t);
      if (o.freqEnd) {
        expTo(src.frequency, Math.max(10, o.freqEnd * S.rate),
          t + rd * clamp(o.sweep == null ? 1 : o.sweep, 0.02, 1));
      }
      if (o.detune) { try { src.detune.value = o.detune; } catch (eD) { } }
      var g = ctx.createGain();
      makeEnv(g.gain, t,
        (o.attack == null ? 0.002 : o.attack) / S.rate,
        o.gain == null ? 0.3 : o.gain,
        (o.decay == null ? dur : o.decay) / S.rate);
      src.connect(g);
      g.connect(v.out);
      try { src.start(t); } catch (e1) { }
      try { src.stop(t + rd + 0.06); } catch (e2) { }
      v.srcs.push(src);
      v.nodes.push(g);
      S.mark(off + dur);
    } catch (e) { /* ignore one layer */ }
  };

  /* mechanical click: short noise tick + pitched tick */
  S.click = function (off, freq, gain, dur) {
    freq = freq || 2500;
    gain = gain == null ? 0.3 : gain;
    var d = dur || 0.01;
    S.noise(off, d, { filter: 'bandpass', freq: freq, q: 5.5, gain: gain, attack: 0.0007, decay: d * 1.4 });
    S.osc(off, d * 1.3, { type: 'triangle', freq: freq * 0.62, freqEnd: freq * 0.32, gain: gain * 0.35, attack: 0.0007, decay: d });
  };

  /* low sine thump with pitch drop */
  S.thump = function (off, f0, f1, gain, dur) {
    S.osc(off, dur || 0.1, { type: 'sine', freq: f0 || 120, freqEnd: f1 || 45, gain: gain == null ? 0.5 : gain, attack: 0.002, decay: dur || 0.1 });
  };

  /* sine bell (dings / beeps) */
  S.bell = function (off, freq, gain, dur, type) {
    S.osc(off, dur || 0.3, { type: type || 'sine', freq: freq, gain: gain == null ? 0.2 : gain, attack: 0.004, decay: dur || 0.3 });
  };
  return S;
}

/* =========================================================================
   VOICE LIFECYCLE
   ========================================================================= */
function makeVoice(t0, vol, pan, sendAmt, lpFreq) {
  var ctx = A.ctx;
  var out = ctx.createGain();
  out.gain.value = Math.max(0.0002, vol);
  var nodes = [out];
  var tail = out;

  if (lpFreq && lpFreq < 16000) {
    try {
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = lpFreq;
      lp.Q.value = 0.4;
      tail.connect(lp);
      tail = lp;
      nodes.push(lp);
    } catch (e) { /* ignore */ }
  }

  if (typeof ctx.createStereoPanner === 'function') {
    try {
      var p = ctx.createStereoPanner();
      p.pan.value = clamp(pan, -1, 1);
      tail.connect(p);
      p.connect(sfxBus);
      nodes.push(p);
    } catch (e) {
      tail.connect(sfxBus);
    }
  } else {
    tail.connect(sfxBus);
  }

  if (sendAmt && sendAmt > 0.001 && reverbSend) {
    try {
      var s = ctx.createGain();
      s.gain.value = sendAmt;
      out.connect(s);
      s.connect(reverbSend);
      nodes.push(s);
    } catch (e) { /* ignore */ }
  }

  return { out: out, nodes: nodes, srcs: [], t0: t0, rate: 1, endAt: t0, dead: false, timer: 0 };
}

function cleanupVoice(v) {
  if (!v || v.dead) return;
  v.dead = true;
  var i;
  try { for (i = 0; i < v.srcs.length; i++) { try { v.srcs[i].stop(0); } catch (e) { } } } catch (e) { }
  for (i = 0; i < v.nodes.length; i++) { try { v.nodes[i].disconnect(); } catch (e) { } }
  if (v.timer) { cancelLater(v.timer); v.timer = 0; }
  try {
    var idx = voices.indexOf(v);
    if (idx >= 0) voices.splice(idx, 1);
  } catch (e) { }
  A.stats.active = voices.length;
}

function pruneDead() {
  var i = 0;
  while (i < voices.length) {
    if (voices[i].dead) voices.splice(i, 1); else i++;
  }
  A.stats.active = voices.length;
}

/* wipe all per-context state when a brand-new AudioContext is built */
function resetVoiceState() {
  try {
    while (voices.length) {
      var v = voices[0];
      cleanupVoice(v);
      if (voices[0] === v) voices.shift();
    }
  } catch (e) { /* ignore */ }
  voices.length = 0;
  try { stopHiss(false); } catch (e) { hiss = null; }
  try { stopAmbience(); } catch (e) { ambienceNodes = null; }
  hiss = null;
  ambienceNodes = null;
  lastPlay = {};
  A.stats.active = 0;
}

/* =========================================================================
   SOUND RECIPES  (canonical names from CONTRACT.md §10)
   ========================================================================= */
var RECIPES = {};

/* ---- gunshots ---------------------------------------------------------- */
RECIPES.shot_pistol = function (S) {
  S.noise(0, 0.1, { filter: 'bandpass', freq: 1800, q: 0.9, gain: 0.85, attack: 0.0012, decay: 0.05 });
  S.noise(0, 0.16, { filter: 'highpass', freq: 1200, q: 0.6, gain: 0.45, attack: 0.001, decay: 0.11 });
  S.thump(0, 155, 52, 0.6, 0.1);
};

RECIPES.shot_rifle = function (S) {
  S.noise(0, 0.3, { filter: 'bandpass', freq: 1250, q: 0.8, gain: 0.95, attack: 0.0012, decay: 0.085 });
  S.noise(0, 0.22, { filter: 'lowpass', freq: 620, q: 0.7, gain: 0.6, attack: 0.002, decay: 0.16 });
  S.noise(0, 0.06, { filter: 'highpass', freq: 2600, q: 0.6, gain: 0.35, attack: 0.001, decay: 0.035 });
  S.thump(0, 118, 46, 0.8, 0.16);
  /* slapback tail */
  S.noise(0.05, 0.2, { filter: 'bandpass', freq: 720, q: 0.9, gain: 0.18, attack: 0.012, decay: 0.18 });
};

RECIPES.shot_smg = function (S) {
  S.noise(0, 0.08, { filter: 'bandpass', freq: 2600, q: 1.2, gain: 0.8, attack: 0.001, decay: 0.038 });
  S.noise(0, 0.11, { filter: 'highpass', freq: 2000, q: 0.6, gain: 0.3, attack: 0.001, decay: 0.07 });
  S.thump(0, 185, 70, 0.45, 0.06);
};

RECIPES.shot_shotgun = function (S) {
  S.noise(0, 0.34, { filter: 'lowpass', freq: 900, q: 0.7, gain: 0.95, attack: 0.0015, decay: 0.18 });
  S.noise(0, 0.3, { filter: 'bandpass', freq: 500, q: 0.8, gain: 0.6, attack: 0.002, decay: 0.28 });
  S.noise(0, 0.1, { filter: 'highpass', freq: 1500, q: 0.5, gain: 0.4, attack: 0.001, decay: 0.06 });
  S.thump(0, 95, 38, 0.9, 0.22);
  S.noise(0.03, 0.3, { filter: 'lowpass', freq: 400, q: 0.6, gain: 0.22, attack: 0.02, decay: 0.28 });
};

RECIPES.shot_sniper = function (S) {
  S.noise(0, 0.5, { filter: 'lowpass', freq: 700, q: 0.7, gain: 1, attack: 0.0015, decay: 0.3 });
  S.noise(0, 0.45, { filter: 'bandpass', freq: 1000, q: 0.6, gain: 0.7, attack: 0.002, decay: 0.4 });
  S.noise(0, 0.12, { filter: 'highpass', freq: 2200, q: 0.5, gain: 0.45, attack: 0.001, decay: 0.07 });
  S.thump(0, 75, 30, 1, 0.38);
  S.noise(0.08, 0.45, { filter: 'lowpass', freq: 300, q: 0.5, gain: 0.25, attack: 0.03, decay: 0.42 });
};

RECIPES.shot_silenced = function (S) {
  S.noise(0, 0.06, { filter: 'lowpass', freq: 550, q: 0.8, gain: 0.32, attack: 0.002, decay: 0.05 });
  S.click(0.004, 2600, 0.18, 0.008);
  S.osc(0, 0.05, { type: 'sine', freq: 110, freqEnd: 70, gain: 0.18, attack: 0.002, decay: 0.05 });
};

/* ---- knife ------------------------------------------------------------- */
RECIPES.knife_swing = function (S) {
  S.noise(0, 0.15, { filter: 'bandpass', freq: 700, freqEnd: 2600, sweep: 0.75, q: 1.5, gain: 0.34, attack: 0.03, decay: 0.12 });
  S.noise(0.06, 0.13, { filter: 'bandpass', freq: 1800, freqEnd: 700, sweep: 0.8, q: 1.2, gain: 0.25, attack: 0.02, decay: 0.11 });
};

RECIPES.knife_hit = function (S) {
  S.noise(0, 0.08, { filter: 'lowpass', freq: 380, q: 0.7, gain: 0.7, attack: 0.001, decay: 0.06 });
  S.noise(0, 0.05, { filter: 'bandpass', freq: 1400, q: 1.5, gain: 0.3, attack: 0.001, decay: 0.04 });
  S.osc(0, 0.06, { type: 'triangle', freq: 3200, freqEnd: 1800, gain: 0.1, attack: 0.001, decay: 0.05 });
  S.thump(0, 180, 90, 0.22, 0.06);
};

/* ---- mechanical -------------------------------------------------------- */
RECIPES.reload_out = function (S) {
  S.click(0, 2200, 0.3, 0.012);
  S.click(0.012, 3100, 0.22, 0.008);
  S.noise(0.03, 0.04, { filter: 'bandpass', freq: 900, q: 2, gain: 0.12, attack: 0.002, decay: 0.035 });
};

RECIPES.reload_in = function (S) {
  S.click(0, 1900, 0.28, 0.012);
  S.click(0.015, 2600, 0.2, 0.01);
  S.click(0.09, 1400, 0.25, 0.02);
  S.noise(0.09, 0.06, { filter: 'bandpass', freq: 500, q: 1, gain: 0.12, attack: 0.003, decay: 0.05 });
};

RECIPES.reload_bolt = function (S) {
  S.click(0, 2600, 0.3, 0.01);
  S.click(0.07, 1600, 0.32, 0.016);
  S.noise(0.07, 0.05, { filter: 'bandpass', freq: 700, q: 2, gain: 0.12, attack: 0.002, decay: 0.04 });
  S.click(0.135, 2100, 0.18, 0.01);
  S.noise(0.135, 0.035, { filter: 'bandpass', freq: 1400, q: 2.5, gain: 0.08, attack: 0.002, decay: 0.03 });
};

RECIPES.dry_fire = function (S) {
  S.click(0, 3200, 0.18, 0.006);
  S.click(0.004, 4200, 0.1, 0.004);
};

RECIPES.weapon_switch = function (S) {
  S.noise(0, 0.08, { filter: 'lowpass', freq: 900, q: 0.8, gain: 0.14, attack: 0.004, decay: 0.07 });
  S.click(0.04, 2400, 0.22, 0.01);
  S.click(0.055, 1800, 0.12, 0.008);
  S.noise(0.045, 0.05, { filter: 'bandpass', freq: 600, q: 1.2, gain: 0.1, attack: 0.002, decay: 0.045 });
};

/* ---- movement ---------------------------------------------------------- */
RECIPES.footstep = function (S, opts) {
  var walk = !!(opts && (opts.walking || opts.walk));
  var scale = walk ? 0.55 : 1;
  var tone = 280 + Math.random() * 300;
  S.noise(0, 0.055 + Math.random() * 0.02, {
    filter: 'lowpass', freq: tone * 1.6, q: 0.8, gain: 0.26 * scale,
    rate: 0.85 + Math.random() * 0.35, attack: 0.002, decay: 0.05
  });
  S.noise(0, 0.045, {
    filter: 'bandpass', freq: tone, q: 1.1, gain: 0.1 * scale,
    rate: 0.8 + Math.random() * 0.4, attack: 0.002, decay: 0.045
  });
  S.thump(0, 95 + Math.random() * 45, 55, 0.2 * scale, 0.05);
};

RECIPES.jump = function (S) {
  S.noise(0, 0.12, { filter: 'lowpass', freq: 800, q: 0.9, gain: 0.18, attack: 0.012, decay: 0.1 });
  S.noise(0.03, 0.09, { filter: 'bandpass', freq: 1200, q: 1.2, gain: 0.1, attack: 0.008, decay: 0.08 });
};

RECIPES.land = function (S) {
  S.thump(0, 110, 45, 0.7, 0.1);
  S.noise(0, 0.1, { filter: 'lowpass', freq: 450, q: 0.7, gain: 0.35, attack: 0.001, decay: 0.09 });
  S.noise(0.005, 0.04, { filter: 'bandpass', freq: 1200, q: 1.2, gain: 0.12, attack: 0.001, decay: 0.035 });
};

/* ---- bullseye / impacts ------------------------------------------------ */
RECIPES.hit_flesh = function (S) {
  S.noise(0, 0.08, { filter: 'bandpass', freq: 420, q: 0.8, gain: 0.7, attack: 0.001, decay: 0.06 });
  S.noise(0, 0.09, { filter: 'lowpass', freq: 200, q: 0.6, gain: 0.45, attack: 0.001, decay: 0.08 });
  S.thump(0, 160, 80, 0.3, 0.06);
};

RECIPES.hit_head = function (S) {
  S.click(0, 3600, 0.35, 0.008);
  S.click(0.006, 2400, 0.22, 0.01);
  S.osc(0, 0.12, { type: 'sine', freq: 1900, freqEnd: 1400, gain: 0.18, attack: 0.002, decay: 0.11 });
  S.noise(0, 0.05, { filter: 'lowpass', freq: 300, q: 0.6, gain: 0.3, attack: 0.001, decay: 0.045 });
};

RECIPES.armor_hit = function (S) {
  S.click(0, 3000, 0.32, 0.007);
  S.osc(0, 0.06, { type: 'triangle', freq: 1200, freqEnd: 900, gain: 0.12, attack: 0.001, decay: 0.05 });
  S.noise(0, 0.035, { filter: 'bandpass', freq: 5200, q: 3, gain: 0.12, attack: 0.001, decay: 0.03 });
};

RECIPES.impact_wall = function (S) {
  S.click(0, 2300, 0.28, 0.008);
  S.noise(0, 0.035, { filter: 'bandpass', freq: 1500, q: 1, gain: 0.2, attack: 0.001, decay: 0.03 });
  S.osc(0, 0.05, { type: 'sine', freq: 2600, freqEnd: 1600, gain: 0.07, attack: 0.001, decay: 0.04 });
};

RECIPES.impact_dirt = function (S) {
  S.noise(0, 0.06, { filter: 'lowpass', freq: 420, q: 0.7, gain: 0.32, attack: 0.001, decay: 0.05 });
  S.thump(0, 140, 80, 0.18, 0.05);
};

/* ---- grenades / explosives -------------------------------------------- */
RECIPES.grenade_throw = function (S) {
  S.noise(0, 0.18, { filter: 'bandpass', freq: 600, freqEnd: 1900, sweep: 0.8, q: 1.2, gain: 0.28, attack: 0.02, decay: 0.16 });
  S.noise(0.04, 0.12, { filter: 'bandpass', freq: 250, q: 0.8, gain: 0.12, attack: 0.01, decay: 0.1 });
};

RECIPES.grenade_bounce = function (S) {
  var f = 900 + Math.random() * 500;
  S.click(0, f, 0.26, 0.01);
  S.thump(0, 160, 90, 0.2, 0.04);
  S.noise(0, 0.04, { filter: 'bandpass', freq: 700, q: 2, gain: 0.12, attack: 0.001, decay: 0.035 });
};

RECIPES.pin_pull = function (S) {
  S.click(0, 2800, 0.28, 0.008);
  S.osc(0, 0.06, { type: 'triangle', freq: 2400, freqEnd: 1700, gain: 0.16, attack: 0.001, decay: 0.055 });
};

RECIPES.explosion = function (S) {
  S.noise(0, 0.6, { filter: 'lowpass', freq: 600, q: 0.6, gain: 1, attack: 0.002, decay: 0.5 });
  S.noise(0, 0.8, { filter: 'lowpass', freq: 180, q: 0.5, gain: 0.8, attack: 0.003, decay: 0.8 });
  S.noise(0.02, 0.25, { filter: 'bandpass', freq: 1200, q: 0.5, gain: 0.5, attack: 0.001, decay: 0.24 });
  S.thump(0, 62, 24, 0.9, 0.7);
  S.noise(0.3, 0.5, { filter: 'lowpass', freq: 120, q: 0.5, gain: 0.4, attack: 0.05, decay: 0.45 });
};

RECIPES.flash_pop = function (S) {
  S.noise(0, 0.07, { filter: 'highpass', freq: 1800, q: 0.5, gain: 0.8, attack: 0.001, decay: 0.05 });
  S.noise(0, 0.1, { filter: 'lowpass', freq: 500, q: 0.6, gain: 0.5, attack: 0.001, decay: 0.08 });
  S.thump(0, 120, 50, 0.35, 0.12);
  /* ringing ears */
  S.osc(0.01, 0.7, { type: 'sine', freq: 3500, gain: 0.1, attack: 0.005, decay: 0.7 });
  S.osc(0.02, 0.9, { type: 'sine', freq: 3150, gain: 0.04, attack: 0.01, decay: 0.85 });
};

RECIPES.smoke_pop = function (S) {
  S.noise(0, 0.12, { filter: 'highpass', freq: 900, q: 0.6, gain: 0.28, attack: 0.002, decay: 0.12 });
  S.click(0, 900, 0.2, 0.01);
  S.noise(0.01, 0.2, { filter: 'bandpass', freq: 2400, q: 0.7, gain: 0.1, attack: 0.01, decay: 0.18 });
};

RECIPES.smoke_hiss = function (S) {
  /* short filtered-noise swell; nades.js retriggers this every 0.45–0.7 s while
     smoke is alive, so overlapping swells merge into a continuous hiss.
     For an explicit continuous loop use CS.Audio.smokeHissStart()/Stop(). */
  S.noise(0, 0.85, { loop: true, filter: 'bandpass', freq: 2800, q: 0.7, gain: 0.07, attack: 0.14, decay: 0.66 });
  S.noise(0, 0.8, { loop: true, filter: 'highpass', freq: 1500, q: 0.5, gain: 0.04, attack: 0.18, decay: 0.6 });
};

RECIPES.fire_crackle = function (S) {
  for (var i = 0; i < 9; i++) {
    var off = Math.random() * 0.55;
    S.noise(off, 0.03 + Math.random() * 0.04, {
      filter: 'bandpass', freq: 1800 + Math.random() * 2600,
      q: 2 + Math.random() * 3, gain: 0.1 + Math.random() * 0.18,
      attack: 0.001, decay: 0.02 + Math.random() * 0.03
    });
  }
  S.noise(0, 0.6, { loop: true, filter: 'lowpass', freq: 300, q: 0.5, gain: 0.05, attack: 0.1, decay: 0.4 });
};

/* ---- bomb / round ------------------------------------------------------ */
RECIPES.bomb_beep = function (S) {
  S.osc(0, 0.09, { type: 'sine', freq: 1200, gain: 0.32, attack: 0.003, decay: 0.08 });
  S.osc(0, 0.09, { type: 'sine', freq: 2400, gain: 0.06, attack: 0.003, decay: 0.06 });
};

RECIPES.bomb_beep_fast = function (S) {
  S.osc(0, 0.07, { type: 'sine', freq: 1400, gain: 0.32, attack: 0.002, decay: 0.06 });
  S.osc(0.075, 0.07, { type: 'sine', freq: 1400, gain: 0.32, attack: 0.002, decay: 0.06 });
  S.osc(0, 0.07, { type: 'sine', freq: 2800, gain: 0.05, attack: 0.002, decay: 0.05 });
};

RECIPES.bomb_plant = function (S) {
  S.click(0, 2200, 0.3, 0.01);
  S.click(0.08, 1200, 0.32, 0.02);
  S.osc(0.08, 0.12, { type: 'square', freq: 600, freqEnd: 900, gain: 0.07, attack: 0.002, decay: 0.1 });
  S.click(0.2, 2600, 0.22, 0.01);
  S.osc(0.22, 0.28, { type: 'sine', freq: 900, freqEnd: 1400, gain: 0.12, attack: 0.01, decay: 0.25 });
};

RECIPES.bomb_planted = function (S) {
  S.click(0, 1800, 0.3, 0.012);
  S.thump(0, 120, 55, 0.5, 0.12);
  S.noise(0, 0.15, { filter: 'lowpass', freq: 500, q: 0.7, gain: 0.3, attack: 0.002, decay: 0.12 });
  S.osc(0.1, 0.2, { type: 'sine', freq: 880, freqEnd: 1320, gain: 0.18, attack: 0.01, decay: 0.18 });
  S.osc(0.1, 0.2, { type: 'square', freq: 440, freqEnd: 660, gain: 0.06, attack: 0.01, decay: 0.16 });
};

RECIPES.defuse_start = function (S) {
  S.osc(0, 0.3, { type: 'square', freq: 280, freqEnd: 1400, gain: 0.09, attack: 0.01, decay: 0.28 });
  S.noise(0, 0.3, { filter: 'bandpass', freq: 2000, q: 2, gain: 0.06, attack: 0.02, decay: 0.26 });
};

RECIPES.defuse_done = function (S) {
  S.osc(0, 0.18, { type: 'triangle', freq: 660, gain: 0.2, attack: 0.005, decay: 0.16 });
  S.osc(0.13, 0.3, { type: 'triangle', freq: 990, gain: 0.22, attack: 0.005, decay: 0.28 });
  S.osc(0.13, 0.3, { type: 'sine', freq: 1980, gain: 0.06, attack: 0.005, decay: 0.25 });
};

var ARP = function (S, notes, step, dur, gain, type) {
  for (var i = 0; i < notes.length; i++) {
    S.osc(i * step, dur, { type: type || 'triangle', freq: notes[i], gain: gain, attack: 0.005, decay: dur - 0.01 });
  }
};

RECIPES.round_start = function (S) {
  ARP(S, [440, 554.37, 659.25], 0.08, 0.16, 0.16, 'triangle');
};

RECIPES.round_win = function (S) {
  ARP(S, [523.25, 659.25, 783.99, 1046.5], 0.09, 0.22, 0.17, 'triangle');
  S.osc(0.36, 0.4, { type: 'triangle', freq: 1046.5, gain: 0.12, attack: 0.008, decay: 0.36 });
};

RECIPES.round_lose = function (S) {
  ARP(S, [440, 349.23, 293.66, 220], 0.11, 0.26, 0.15, 'triangle');
  S.osc(0.44, 0.5, { type: 'triangle', freq: 220, gain: 0.12, attack: 0.01, decay: 0.45 });
};

RECIPES.match_win = function (S) {
  ARP(S, [523.25, 659.25, 783.99, 1046.5, 1318.5], 0.1, 0.26, 0.16, 'triangle');
  S.osc(0.5, 0.7, { type: 'triangle', freq: 523.25, gain: 0.1, attack: 0.01, decay: 0.6 });
  S.osc(0.5, 0.7, { type: 'triangle', freq: 659.25, gain: 0.1, attack: 0.01, decay: 0.6 });
  S.osc(0.5, 0.7, { type: 'triangle', freq: 783.99, gain: 0.1, attack: 0.01, decay: 0.6 });
};

RECIPES.match_lose = function (S) {
  ARP(S, [392, 349.23, 311.13, 261.63, 196], 0.14, 0.34, 0.14, 'triangle');
  S.osc(0.7, 0.8, { type: 'sine', freq: 196, gain: 0.1, attack: 0.02, decay: 0.7 });
};

/* ---- UI / special ------------------------------------------------------ */
RECIPES.buy_click = function (S) {
  S.osc(0, 0.04, { type: 'square', freq: 900, gain: 0.1, attack: 0.002, decay: 0.035 });
  S.click(0.005, 2200, 0.15, 0.008);
};

RECIPES.ui_hover = function (S) {
  S.osc(0, 0.035, { type: 'sine', freq: 1500, gain: 0.05, attack: 0.003, decay: 0.03 });
};

RECIPES.ui_click = function (S) {
  S.osc(0, 0.05, { type: 'square', freq: 1800, gain: 0.08, attack: 0.002, decay: 0.045 });
  S.click(0, 2600, 0.12, 0.006);
};

RECIPES.whizz = function (S) {
  S.noise(0, 0.16, { filter: 'bandpass', freq: 2200, freqEnd: 600, sweep: 0.9, q: 6, gain: 0.3, attack: 0.02, decay: 0.12 });
  S.noise(0.1, 0.1, { filter: 'bandpass', freq: 900, freqEnd: 1800, sweep: 0.9, q: 6, gain: 0.2, attack: 0.01, decay: 0.08 });
};

RECIPES.decoy_shot = function (S) {
  RECIPES.shot_pistol(S);
  S.noise(0.03, 0.12, { filter: 'bandpass', freq: 900, q: 1, gain: 0.08, attack: 0.005, decay: 0.1 });
};

RECIPES.awp_zoom = function (S) {
  S.click(0, 2000, 0.25, 0.008);
  S.osc(0.01, 0.06, { type: 'sine', freq: 400, gain: 0.1, attack: 0.002, decay: 0.05 });
  S.click(0.09, 2600, 0.18, 0.008);
};

RECIPES.kill_ding = function (S) {
  S.osc(0, 0.35, { type: 'sine', freq: 880, gain: 0.22, attack: 0.004, decay: 0.3 });
  S.osc(0.07, 0.4, { type: 'sine', freq: 1320, gain: 0.18, attack: 0.004, decay: 0.35 });
};

RECIPES.headshot_ding = function (S) {
  S.osc(0, 0.3, { type: 'sine', freq: 1568, gain: 0.22, attack: 0.004, decay: 0.25 });
  S.osc(0.05, 0.42, { type: 'sine', freq: 2093, gain: 0.16, attack: 0.004, decay: 0.36 });
  S.click(0, 3000, 0.08, 0.005);
};

/* =========================================================================
   BALANCE TABLES
   ========================================================================= */
var LEVELS = {
  shot_pistol: 0.9, shot_rifle: 1, shot_smg: 0.85, shot_shotgun: 1, shot_sniper: 1, shot_silenced: 0.5,
  knife_swing: 0.7, knife_hit: 0.85,
  reload_out: 0.7, reload_in: 0.75, reload_bolt: 0.75, dry_fire: 0.45, weapon_switch: 0.6,
  footstep: 0.55, jump: 0.5, land: 0.8,
  hit_flesh: 0.85, hit_head: 0.9, armor_hit: 0.8, impact_wall: 0.6, impact_dirt: 0.55,
  grenade_throw: 0.6, grenade_bounce: 0.6, pin_pull: 0.55,
  explosion: 1, flash_pop: 0.95, smoke_pop: 0.7, smoke_hiss: 0.8, fire_crackle: 0.6,
  bomb_beep: 0.7, bomb_beep_fast: 0.75, bomb_plant: 0.8, bomb_planted: 0.9,
  defuse_start: 0.7, defuse_done: 0.8,
  round_start: 0.7, round_win: 0.7, round_lose: 0.7, match_win: 0.8, match_lose: 0.8,
  buy_click: 0.5, ui_hover: 0.45, ui_click: 0.5,
  whizz: 0.7, decoy_shot: 0.65, awp_zoom: 0.6,
  kill_ding: 0.7, headshot_ding: 0.7
};

var SEND = {
  shot_pistol: 0.12, shot_rifle: 0.16, shot_smg: 0.08, shot_shotgun: 0.2, shot_sniper: 0.3,
  shot_silenced: 0.03, decoy_shot: 0.14,
  explosion: 0.4, flash_pop: 0.25, smoke_pop: 0.1, smoke_hiss: 0.06,
  impact_wall: 0.08, grenade_bounce: 0.05, knife_hit: 0.05,
  fire_crackle: 0.05, bomb_plant: 0.06, bomb_planted: 0.12, defuse_start: 0.05, defuse_done: 0.06,
  round_start: 0.1, round_win: 0.12, round_lose: 0.12, match_win: 0.14, match_lose: 0.14,
  kill_ding: 0.06, headshot_ding: 0.06, awp_zoom: 0.04
};

var MIN_GAP = {
  footstep: 0.06, land: 0.08, jump: 0.1,
  ui_hover: 0.06, ui_click: 0.05, buy_click: 0.05,
  dry_fire: 0.1, bomb_beep: 0.12, bomb_beep_fast: 0.1,
  hit_flesh: 0.02, hit_head: 0.02, armor_hit: 0.02,
  impact_wall: 0.02, impact_dirt: 0.02,
  bomb_planted: 0.25, bomb_plant: 0.2
};

/* alias table + fuzzy family resolution (unknown keys stay silent) */
var ALIAS = {
  switch: 'weapon_switch', weapon_switch: 'weapon_switch',
  reload_start: 'reload_out', reload_end: 'reload_in',
  beep: 'bomb_beep', bomb_tick: 'bomb_beep',
  plant: 'bomb_plant', defuse: 'defuse_start', defused: 'defuse_done',
  headshot: 'headshot_ding', kill: 'kill_ding',
  win: 'round_win', lose: 'round_lose', roundend: 'round_win'
};

function resolve(name) {
  if (!name || typeof name !== 'string') return null;
  if (RECIPES[name]) return name;
  var low = name.toLowerCase();
  if (RECIPES[low]) return low;
  var al = ALIAS[low];
  if (al && RECIPES[al]) return al;
  /* weapon ids / variants -> closest gun family */
  if (low.indexOf('shot_') === 0 || low.indexOf('fire_') === 0 || low.indexOf('weapon_') === 0) {
    if (low.indexOf('silenc') >= 0) return 'shot_silenced';
    if (low.indexOf('sniper') >= 0 || low.indexOf('awp') >= 0 || low.indexOf('scout') >= 0) return 'shot_sniper';
    if (low.indexOf('shotgun') >= 0 || low.indexOf('nova') >= 0) return 'shot_shotgun';
    if (low.indexOf('smg') >= 0 || low.indexOf('mp9') >= 0 || low.indexOf('mp7') >= 0 || low.indexOf('mac') >= 0) return 'shot_smg';
    if (low.indexOf('deagle') >= 0 || low.indexOf('pistol') >= 0 || low.indexOf('glock') >= 0 ||
      low.indexOf('usp') >= 0 || low.indexOf('p250') >= 0) return 'shot_pistol';
    return 'shot_rifle';
  }
  if (low.indexOf('reload') >= 0) return low.indexOf('bolt') >= 0 ? 'reload_bolt' : (low.indexOf('out') >= 0 ? 'reload_out' : 'reload_in');
  if (low.indexOf('foot') >= 0 || low.indexOf('step') >= 0) return 'footstep';
  if (low.indexOf('land') >= 0) return 'land';
  if (low.indexOf('jump') >= 0) return 'jump';
  if (low.indexOf('explo') >= 0 || low.indexOf('he_') === 0) return 'explosion';
  if (low.indexOf('flash') >= 0) return 'flash_pop';
  if (low.indexOf('smoke') >= 0) return 'smoke_hiss';
  if (low.indexOf('whizz') >= 0 || low.indexOf('ricochet') >= 0) return 'whizz';
  if (low.indexOf('ding') >= 0) return 'kill_ding';
  if (low.indexOf('bomb') >= 0) {
    if (low.indexOf('defus') >= 0 || low.indexOf('diffus') >= 0) return 'defuse_done';
    if (low.indexOf('plant') >= 0) return 'bomb_planted';
    return 'bomb_beep';
  }
  if (low.indexOf('defus') >= 0) return 'defuse_start';
  return null;
}

/* =========================================================================
   PUBLIC METHOD IMPLEMENTATIONS
   ========================================================================= */
function doSetVolume(self, v) {
  var val = clamp(isNum(v) ? v : 0, 0, 1);
  self.volume = val;
  if (self.master) {
    try { self.master.gain.value = self.muted ? 0 : val; } catch (e) { /* ignore */ }
  }
}

function doSetMuted(self, m) {
  self.muted = m;
  if (self.master) {
    try { self.master.gain.value = m ? 0 : clamp(self.volume, 0, 1); } catch (e) { /* ignore */ }
  }
}

function doPlay(self, name, opts) {
  try {
    opts = opts || {};
    var ctx = self.ctx;
    if (!ctx) { doInit(self); ctx = self.ctx; }
    if (!ctx) return;
    if (ctx.state === 'suspended') resumeCtx(ctx);

    var key = resolve(name);
    if (!key || !RECIPES[key]) return;

    var tNow = isNum(ctx.currentTime) ? ctx.currentTime : 0;
    var gap = MIN_GAP[key] === undefined ? 0.02 : MIN_GAP[key];
    var last = lastPlay[key];
    if (last !== undefined && tNow >= last && (tNow - last) < gap) return;

    /* --- volume / pan / distance --- */
    var level = LEVELS[key] === undefined ? 1 : LEVELS[key];
    var vol = (isNum(opts.volume) ? opts.volume : 1) * level;
    var pan = isNum(opts.pan) ? opts.pan : 0;
    var lpFreq = 0;

    var pos = opts.pos;
    if (pos && isNum(pos.x)) {
      var E = CS.Engine;
      if (E && E.eye && E.right && isNum(E.eye.x) && isNum(E.right.x)) {
        var dx = pos.x - E.eye.x;
        var dy = (isNum(pos.y) ? pos.y : 0) - E.eye.y;
        var dz = (isNum(pos.z) ? pos.z : 0) - E.eye.z;
        var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > MAX_DIST) return;                    /* out of earshot */
        vol *= 1 / (1 + d * 0.18);                   /* ~1/(1+d*0.18) */
        if (d > 0.001) {
          var dirDot = (dx * E.right.x + dy * E.right.y + dz * E.right.z) / d;
          pan = clamp(pan + dirDot * Math.min(1, d / 2), -1, 1);
        }
        if (d > 10) lpFreq = 16000 / (1 + (d - 10) * 0.14);  /* distance muffle */
      }
      /* no camera available -> gain 1 / pan 0 (explicit spec fallback) */
    }

    vol = clamp(vol, 0, 2);
    if (vol < 0.0008) return;

    var rate = isNum(opts.rate) ? clamp(opts.rate, 0.25, 4) : 1;
    if (key === 'footstep' && !isNum(opts.rate)) rate *= 0.9 + Math.random() * 0.25;

    /* --- voice stealing (oldest first) --- */
    pruneDead();
    while (voices.length >= MAX_VOICES) {
      var old = voices[0];
      if (!old) break;
      cleanupVoice(old);
      if (voices[0] === old) { voices.shift(); break; }
    }

    var voice = makeVoice(tNow + 0.004, vol, pan, SEND[key] || 0, lpFreq);
    voice.rate = rate;
    var S = makeSynth(voice);
    try {
      RECIPES[key](S, opts);
    } catch (eR) {
      cleanupVoice(voice);
      return;
    }

    var dur = Math.max(0.08, S.dur + 0.06);
    voice.endAt = voice.t0 + dur;
    voice.timer = later(function () { cleanupVoice(voice); }, Math.max(100, dur * 1000 + 220));
    voices.push(voice);
    lastPlay[key] = tNow;
    self.stats.played++;
    self.stats.active = voices.length;
  } catch (e) {
    /* a sound must never break gameplay */
  }
}

/* ---------------- looping smoke hiss ---------------- */
function teardownHiss(h) {
  if (!h) return;
  try { if (h.src) h.src.stop(0); } catch (e) { }
  for (var i = 0; i < h.nodes.length; i++) { try { h.nodes[i].disconnect(); } catch (e) { } }
}

function startHiss() {
  try {
    if (!A.ctx) { doInit(A); }
    if (!A.ctx || hiss || !noiseBuf) return;
    var ctx = A.ctx;
    var src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    var bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 3200;
    bp.Q.value = 0.7;
    var hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1200;
    hp.Q.value = 0.5;
    var g = ctx.createGain();
    var t = isNum(ctx.currentTime) ? ctx.currentTime : 0;
    try {
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.045, t + 0.5);
    } catch (e) { g.gain.value = 0.045; }
    src.connect(bp); bp.connect(hp); hp.connect(g); g.connect(sfxBus);
    try { src.start(t, Math.random() * 0.4); } catch (e) { try { src.start(t); } catch (e2) { } }
    hiss = { src: src, nodes: [src, bp, hp, g], gain: g };
  } catch (e) { hiss = null; }
}

function stopHiss(fade) {
  var h = hiss;
  if (!h) return;
  hiss = null;
  try {
    if (fade && A.ctx && h.gain) {
      var t = isNum(A.ctx.currentTime) ? A.ctx.currentTime : 0;
      try {
        h.gain.gain.cancelScheduledValues(t);
        h.gain.gain.setValueAtTime(Math.max(0.0001, h.gain.gain.value || 0.0001), t);
        h.gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
        later(function () { teardownHiss(h); }, 380);
        return;
      } catch (e) { /* fall through */ }
    }
    teardownHiss(h);
  } catch (e) { teardownHiss(h); }
}

/* ---------------- ambience (quiet wind/drone) ---------------- */
function startAmbience() {
  if (ambienceNodes || !A.ctx || !noiseBuf) return;
  try {
    var ctx = A.ctx;
    var src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 190;
    lp.Q.value = 0.7;
    var bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 430;
    bp.Q.value = 0.6;
    var g = ctx.createGain();
    var t = isNum(ctx.currentTime) ? ctx.currentTime : 0;
    try {
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.03, t + 2.5);
    } catch (e) { g.gain.value = 0.03; }
    /* slow swell LFO */
    var lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.07;
    var lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.012;
    try { lfo.connect(lfoGain); lfoGain.connect(g.gain); } catch (e) { }
    src.connect(lp); lp.connect(bp); bp.connect(g); g.connect(A.master);
    try { src.start(t, Math.random() * 0.5); } catch (e) { try { src.start(t); } catch (e2) { } }
    try { lfo.start(t); } catch (e) { }
    ambienceNodes = { src: src, lfo: lfo, nodes: [src, lp, bp, g, lfo, lfoGain] };
  } catch (e) { ambienceNodes = null; }
}

function stopAmbience() {
  var a = ambienceNodes;
  if (!a) return;
  ambienceNodes = null;
  try { if (a.src) a.src.stop(0); } catch (e) { }
  try { if (a.lfo) a.lfo.stop(0); } catch (e) { }
  for (var i = 0; i < a.nodes.length; i++) { try { a.nodes[i].disconnect(); } catch (e) { } }
}

function doAmbience(self, on) {
  self._ambienceWanted = on;
  if (!self.ctx) { if (on) doInit(self); else return; }
  if (!self.ctx) return;
  if (on) startAmbience(); else stopAmbience();
}

function doStopAll() {
  try {
    while (voices.length) {
      var v = voices[0];
      cleanupVoice(v);
      if (voices[0] === v) voices.shift();
    }
    stopHiss(true);
    stopAmbience();
    A._ambienceWanted = false;
    A.stats.active = 0;
  } catch (e) { /* never throw */ }
}

/* keep a stable reference for the placeholder-era code / debug */
A._resolve = resolve;
A._recipes = RECIPES;

})(typeof window !== 'undefined' ? window.CS : (typeof globalThis !== 'undefined' ? globalThis.CS : undefined));
