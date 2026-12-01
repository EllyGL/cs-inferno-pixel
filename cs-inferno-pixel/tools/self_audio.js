/* tools/self_audio.js — headless validation for src/audio.js (AUDIO module).
   Usage: node tools/self_audio.js
   Loads src/audio.js in a vm with a fake WebAudio implementation, then asserts:
     - init() creates ctx/master/limiter/convolver and is idempotent
     - every sound name from CONTRACT.md §10 plays without throwing & makes sources
     - unknown names / play-before-init / null ctx never throw
     - volume, mute, stats, 3D distance falloff, stopAll, hiss, ambience
   Prints PASS/FAIL + the list of names that failed. Exit code 1 on failure. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'src', 'audio.js'), 'utf8');

/* ---- names required by CONTRACT.md §10 (line 214) ---- */
const CONTRACT_NAMES = [
  'shot_pistol', 'shot_rifle', 'shot_smg', 'shot_shotgun', 'shot_sniper', 'shot_silenced',
  'knife_swing', 'knife_hit',
  'reload_out', 'reload_in', 'reload_bolt', 'dry_fire',
  'footstep', 'jump', 'land',
  'hit_flesh', 'hit_head', 'armor_hit', 'impact_wall', 'impact_dirt',
  'grenade_throw', 'grenade_bounce', 'pin_pull', 'explosion', 'flash_pop',
  'smoke_pop', 'smoke_hiss', 'fire_crackle',
  'bomb_beep', 'bomb_plant', 'bomb_beep_fast', 'defuse_start', 'defuse_done',
  'round_start', 'round_win', 'round_lose',
  'buy_click', 'ui_hover', 'ui_click', 'whizz', 'decoy_shot', 'awp_zoom',
  'kill_ding', 'headshot_ding'
];
/* extra canonical names implemented beyond the contract list
   (bomb_planted is used by game.js when the bomb is armed) */
const EXTRA_NAMES = ['weapon_switch', 'match_win', 'match_lose', 'bomb_planted'];

/* ---------------- fake AudioParam ---------------- */
function fakeParam(v) {
  return {
    value: v,
    setValueAtTime(x) { this.value = x; return this; },
    linearRampToValueAtTime(x) { this.value = x; return this; },
    exponentialRampToValueAtTime(x) {
      if (!(typeof x === 'number' && isFinite(x) && x > 0)) {
        throw new Error('exponentialRampToValueAtTime target must be > 0, got ' + x);
      }
      this.value = x;
      return this;
    },
    setTargetAtTime(x) { this.value = x; return this; },
    cancelScheduledValues() { return this; },
    setValueCurveAtTime() { return this; }
  };
}

/* ---------------- fake audio nodes ---------------- */
function fakeNode(extra) {
  const n = {
    connect(t) { (this._out = this._out || []).push(t); return t; },
    disconnect() { this._disconnected = true; }
  };
  return Object.assign(n, extra || {});
}

let sourceCount = 0;

class FakeCtx {
  constructor() {
    this.sampleRate = 44100;
    this.currentTime = 0;
    this.state = 'running';
    this.destination = fakeNode();
    this._resumes = 0;
    this._nodes = [];
    this._sources = [];
  }
  resume() { this._resumes++; this.state = 'running'; return Promise.resolve(); }
  close() { return Promise.resolve(); }
  createGain() { const n = fakeNode({ gain: fakeParam(1) }); this._nodes.push(n); return n; }
  createOscillator() {
    const o = fakeNode({
      type: 'sine', frequency: fakeParam(440), detune: fakeParam(0),
      started: false, stopped: false,
      start(t) { this.started = true; this.startTime = t; },
      stop(t) { this.stopped = true; this.stopTime = t; }
    });
    sourceCount++; this._sources.push(o); return o;
  }
  createBufferSource() {
    const s = fakeNode({
      buffer: null, loop: false, playbackRate: fakeParam(1),
      started: false, stopped: false,
      start(t, off, dur) { this.started = true; this.startTime = t; this.offset = off; this.duration = dur; },
      stop(t) { this.stopped = true; this.stopTime = t; }
    });
    sourceCount++; this._sources.push(s); return s;
  }
  createBiquadFilter() {
    const f = fakeNode({ type: 'lowpass', frequency: fakeParam(1000), Q: fakeParam(1), gain: fakeParam(0), detune: fakeParam(0) });
    this._nodes.push(f); return f;
  }
  createConvolver() { const c = fakeNode({ buffer: null, normalize: true }); this._nodes.push(c); return c; }
  createBuffer(ch, len, sr) {
    const data = [];
    for (let i = 0; i < ch; i++) data.push(new Float32Array(len));
    return {
      numberOfChannels: ch, length: len, sampleRate: sr,
      getChannelData: (i) => data[i]
    };
  }
  createDynamicsCompressor() {
    return fakeNode({
      threshold: fakeParam(-24), knee: fakeParam(30), ratio: fakeParam(12),
      attack: fakeParam(0.003), release: fakeParam(0.25)
    });
  }
  createStereoPanner() { const p = fakeNode({ pan: fakeParam(0) }); this._nodes.push(p); return p; }
}

/* ---------------- load module in a vm sandbox ---------------- */
function loadAudio(useCtx) {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    document: { addEventListener() { }, removeEventListener() { } },
    CS: {
      Engine: { eye: { x: 0, y: 1.6, z: 0 }, right: { x: 1, y: 0, z: 0 } }
    }
  };
  sandbox.window = sandbox;
  if (useCtx) sandbox.AudioContext = FakeCtx;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'src/audio.js' });
  return sandbox;
}

const failed = [];
const notes = [];
function check(cond, msg) {
  if (!cond) failed.push(msg);
  return !!cond;
}
function section(name) { notes.push('\n[' + name + ']'); }

(async function main() {
  let sandbox = loadAudio(true);
  let A = sandbox.CS.Audio;
  let ctx = null;

  section('module load');
  check(!!A, 'CS.Audio missing after load');
  check(A && A.stats && A.stats.played === 0 && A.stats.active === 0, 'stats not initialised to {played:0,active:0}');
  check(A && typeof A.play === 'function' && typeof A.init === 'function', 'public API missing');
  check(A && typeof A.setVolume === 'function' && typeof A.getVolume === 'function', 'volume API missing');
  check(A && typeof A.ambience === 'function' && typeof A.stopAll === 'function', 'ambience/stopAll missing');
  check(A && typeof A.setMuted === 'function', 'setMuted missing');
  check(A && typeof A.smokeHissStart === 'function' && typeof A.smokeHissStop === 'function', 'smokeHissStart/Stop missing');

  section('play before init (must never throw)');
  let threw = false;
  try { A.play('shot_rifle'); } catch (e) { threw = true; notes.push('  play-before-init threw: ' + e.message); }
  check(!threw, 'play() before init threw');
  check(!!A.ctx, 'play() before init failed to lazily create context');

  section('init');
  threw = false;
  try { A.init(); } catch (e) { threw = true; }
  check(!threw, 'init() threw');
  check(A.ready === true, 'ready flag not set');
  check(A.ctx instanceof FakeCtx, 'ctx is not the AudioContext');
  check(!!A.master && !!A.master.gain, 'master gain missing');
  check(!!A.limiter && typeof A.limiter.connect === 'function', 'limiter missing');
  check(!!A.reverb && !!A.reverb.buffer, 'reverb convolver/impedance buffer missing');
  check(A.reverb && A.reverb.buffer && Math.abs(A.reverb.buffer.length - 11025) <= 1,
    'reverb impulse length != 0.25s (' + (A.reverb && A.reverb.buffer && A.reverb.buffer.length) + ')');
  const firstCtx = A.ctx;
  threw = false;
  try { A.init(); A.init(); } catch (e) { threw = true; }
  check(!threw, 'repeated init() threw');
  check(A.ctx === firstCtx, 'repeated init() recreated context');
  ctx = A.ctx;

  section('volume');
  A.setVolume(0.42);
  check(Math.abs(A.getVolume() - 0.42) < 1e-6, 'getVolume() != 0.42 (got ' + A.getVolume() + ')');
  check(Math.abs(A.master.gain.value - 0.42) < 1e-6, 'master gain != volume');
  A.setVolume(5);
  check(A.getVolume() === 1, 'setVolume(5) not clamped to 1');
  A.setVolume(-3);
  check(A.getVolume() === 0, 'setVolume(-3) not clamped to 0');
  A.setVolume(0.7);

  section('all contract sounds');
  const soundFailures = [];
  const missingResolve = [];
  const playedBaseline = A.stats.played;
  for (const name of CONTRACT_NAMES.concat(EXTRA_NAMES)) {
    if (!A._resolve(name)) { missingResolve.push(name); continue; }
    ctx.currentTime += 0.2;                       // defeat per-name spam guard
    const before = ctx._sources.length;
    const playedBefore = A.stats.played;
    let err = null;
    try { A.play(name, { volume: 0.9 }); } catch (e) { err = e; }
    if (err) { soundFailures.push(name + ' [threw: ' + err.message + ']'); continue; }
    if (ctx._sources.length <= before) soundFailures.push(name + ' [produced no sources]');
    if (A.stats.played !== playedBefore + 1) soundFailures.push(name + ' [stats.played did not increment]');
  }
  check(missingResolve.length === 0, 'unresolvable sound names: ' + missingResolve.join(', '));
  check(soundFailures.length === 0, 'sound failures:\n    ' + soundFailures.join('\n    '));
  check(A.stats.played === playedBaseline + CONTRACT_NAMES.length + EXTRA_NAMES.length,
    'stats.played after full sweep = ' + A.stats.played + ' expected ' + (playedBaseline + CONTRACT_NAMES.length + EXTRA_NAMES.length));

  section('unknown names are silent + harmless');
  ctx.currentTime += 0.2;
  let playedBefore = A.stats.played;
  let srcBefore = ctx._sources.length;
  threw = false;
  try {
    A.play('definitely_not_a_sound_xyz');
    A.play('');
    A.play(null);
    A.play(undefined);
  } catch (e) { threw = true; notes.push('  unknown-name play threw: ' + e.message); }
  check(!threw, 'unknown name / empty name threw');
  check(A.stats.played === playedBefore, 'unknown name incremented stats.played');
  check(ctx._sources.length === srcBefore, 'unknown name created sources');
  threw = false;
  try { A.play('shot_'); } catch (e) { threw = true; } // partial prefix must at least never throw
  check(!threw, 'partial family prefix threw');

  section('3D positioning');
  ctx.currentTime += 0.2;
  playedBefore = A.stats.played;
  A.play('impact_wall', { pos: { x: 100, y: 0, z: 0 } });
  check(A.stats.played === playedBefore, 'sound 100m away was not culled (max distance 45m)');
  ctx.currentTime += 0.2;
  A.play('impact_wall', { pos: { x: 2, y: 1.6, z: 0 } });
  check(A.stats.played === playedBefore + 1, 'near 3D sound did not play');
  threw = false;
  try { A.play('shot_rifle', { pos: { x: 3, y: 1, z: -4 }, volume: 0.5, rate: 1.5, pan: 0.2 }); } catch (e) { threw = true; }
  check(!threw, 'combined pos/volume/rate/pan play threw');

  section('rate + zero volume');
  ctx.currentTime += 0.2;
  playedBefore = A.stats.played;
  A.play('ui_click', { volume: 0 });
  check(A.stats.played === playedBefore, 'volume:0 still played');
  ctx.currentTime += 0.2;
  A.play('shot_pistol', { rate: 2 });
  check(A.stats.played === playedBefore + 1, 'rate-scaled play failed');

  section('voice limiting + spam guard');
  A.stopAll();
  ctx.currentTime += 1;
  playedBefore = A.stats.played;
  A.play('footstep');
  A.play('footstep');                 // same ctx time -> blocked by 60ms min gap
  check(A.stats.played === playedBefore + 1, 'footstep spam guard failed (played=' + (A.stats.played - playedBefore) + ')');
  A.stopAll();
  ctx.currentTime += 1;
  for (let i = 0; i < 40; i++) { ctx.currentTime += 0.05; A.play('shot_pistol'); }
  check(A.stats.active <= 24, 'voice cap exceeded: active=' + A.stats.active);
  check(A.stats.active === 24, 'voice steal did not saturate at 24 (active=' + A.stats.active + ')');

  section('mute');
  A.setMuted(true);
  check(Math.abs(A.master.gain.value) < 1e-9, 'muted master gain != 0');
  threw = false;
  try { A.play('ui_click'); } catch (e) { threw = true; }
  check(!threw, 'play while muted threw');
  A.setMuted(false);
  check(Math.abs(A.master.gain.value - 0.7) < 1e-9, 'unmute did not restore volume');

  section('natural voice cleanup');
  A.stopAll();
  ctx.currentTime += 0.2;
  A.play('ui_click');
  check(A.stats.active >= 1, 'active voice not tracked');
  await new Promise((r) => setTimeout(r, 650));
  check(A.stats.active === 0, 'voices not disconnected after end (active=' + A.stats.active + ')');

  section('hiss + ambience');
  threw = false;
  try {
    A.smokeHissStart();
    A.smokeHissStart();   // idempotent
    A.smokeHissStop();
    A.ambience(true);
    A.ambience(false);
  } catch (e) { threw = true; notes.push('  hiss/ambience threw: ' + e.message); }
  check(!threw, 'smokeHiss/ambience threw');

  section('stopAll');
  ctx.currentTime += 0.2;
  A.play('explosion', { pos: { x: 1, y: 1, z: 1 } });
  await new Promise((r) => setTimeout(r, 60));
  threw = false;
  try { A.stopAll(); } catch (e) { threw = true; }
  check(!threw, 'stopAll() threw');
  check(A.stats.active === 0, 'stopAll() left active voices: ' + A.stats.active);

  section('null ctx recovery');
  A.ctx = null;
  A.ready = false;
  threw = false;
  playedBefore = A.stats.played;
  try { A.play('reload_in'); } catch (e) { threw = true; }
  check(!threw, 'play() with null ctx threw');
  check(!!A.ctx, 'play() with null ctx did not recover a context');
  check(A.stats.played === playedBefore + 1, 'recovered ctx did not play');

  section('no AudioContext fallback (headless-like)');
  const bare = loadAudio(false);
  const B = bare.CS.Audio;
  threw = false;
  try { B.init(); B.play('shot_rifle', { pos: { x: 1, y: 1, z: 1 } }); B.setVolume(0.5); B.stopAll(); B.ambience(true); } catch (e) { threw = true; }
  check(!threw, 'no-AudioContext fallback threw');
  check(B.ready === false, 'no-AudioContext fallback claims ready');
  check(B.stats.played === 0, 'no-AudioContext fallback counted plays');

  /* ---------------- report ---------------- */
  console.log('\n=== AUDIO SELF-TEST ===');
  console.log('contract names checked : ' + CONTRACT_NAMES.length);
  console.log('extra names checked    : ' + EXTRA_NAMES.length + ' (' + EXTRA_NAMES.join(', ') + ')');
  if (soundFailures.length) {
    console.log('failed names:');
    for (const f of soundFailures) console.log('  - ' + f);
  } else {
    console.log('every sound name played and produced audio nodes: OK');
  }
  console.log('stats: ' + JSON.stringify(A.stats));
  for (const n of notes) console.log(n);
  if (failed.length) {
    console.log('\nFAIL: ' + failed.length + ' assertion(s)');
    for (const f of failed) console.log('  X ' + f);
    process.exit(1);
  } else {
    console.log('\nPASS: all ' + (CONTRACT_NAMES.length + EXTRA_NAMES.length) + ' sound names + robustness checks');
    process.exit(0);
  }
})().catch((e) => {
  console.error('SELF-TEST CRASH:', e && e.stack || e);
  process.exit(2);
});
