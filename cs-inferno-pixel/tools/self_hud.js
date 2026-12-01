/* tools/self_hud.js — HUD self-test.
   vm-loads core.js + hud.js with a fake DOM and a fake CS.Game / CS.MAP /
   CS.Weapons / CS.Nades / CS.Audio, then asserts:
     - init creates all HUD elements + injected <style>
     - update() survives 60 frames against a fake game (and without CS.Game)
     - isMenuOpen() toggles for main / buy / pause / scoreboard / matchEnd
     - buy menu opens (B), closes (Esc), scoreboard holds on Tab, Esc pauses
     - killfeed / hitmarker / flash / result / hint / death screen work
     - round banners appear on freeze / end / match end
     - formatTime + round-number helpers are correct
     - settings persist to localStorage cs_inferno_settings
   Usage: node tools/self_hud.js          (exit code 0 = all PASS) */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; failures.push(name + (extra ? ' (' + extra + ')' : '')); console.log('FAIL ' + name + (extra ? '  <- ' + extra : '')); }
}
function section(t) { console.log('\n--- ' + t + ' ---'); }

/* ---------------- fake DOM ---------------- */
function makeStyle() {
  const s = {
    setProperty(k, v) { s[k] = String(v); },
    getPropertyValue(k) { return s[k] || ''; },
    removeProperty(k) { delete s[k]; }
  };
  return s;
}
function makeClassList(el) {
  function list() { return String(el.className || '').split(/\s+/).filter(Boolean); }
  return {
    add(c) { const l = list(); if (l.indexOf(c) < 0) l.push(c); el.className = l.join(' '); },
    remove(c) { el.className = list().filter(x => x !== c).join(' '); },
    toggle(c, f) { const has = list().indexOf(c) >= 0; const want = f === undefined ? !has : !!f; if (want) this.add(c); else this.remove(c); },
    contains(c) { return list().indexOf(c) >= 0; }
  };
}
function make2d(canvas) {
  const ctx = {
    canvas, calls: 0, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, font: '',
    textAlign: 'left', textBaseline: 'alphabetic', globalAlpha: 1, lineCap: 'butt',
    save() { ctx.calls++; }, restore() { ctx.calls++; }, beginPath() { ctx.calls++; },
    closePath() { ctx.calls++; }, rect() { ctx.calls++; }, clip() { ctx.calls++; },
    clearRect() { ctx.calls++; }, fillRect() { ctx.calls++; }, strokeRect() { ctx.calls++; },
    arc() { ctx.calls++; }, moveTo() { ctx.calls++; }, lineTo() { ctx.calls++; },
    fill() { ctx.calls++; }, stroke() { ctx.calls++; }, translate() { ctx.calls++; },
    rotate() { ctx.calls++; }, transform() { ctx.calls++; }, scale() { ctx.calls++; },
    setTransform() { ctx.calls++; }, drawImage() { ctx.calls++; },
    fillText() { ctx.calls++; }, strokeText() { ctx.calls++; },
    measureText() { return { width: 10 }; },
    createLinearGradient() { return { addColorStop() { } }; },
    putImageData() { ctx.calls++; }, getImageData() { return { data: [] }; }
  };
  return ctx;
}

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.id = '';
    this.className = '';
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = makeStyle();
    this.classList = makeClassList(this);
    this._text = '';
    this._html = '';
    this._listeners = {};
    this.offsetWidth = 1280; this.offsetHeight = 720;
    this.clientWidth = 1280; this.clientHeight = 720;
    this.width = 1280; this.height = 720;
    this._ctx2d = null;
  }
  get textContent() {
    if (this.children && this.children.length) return this.children.map(c => c.textContent).join('');
    return this._text;
  }
  set textContent(v) { this._text = String(v); this.children = []; }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v); if (v === '') this.children = []; }
  appendChild(c) { if (!c) return c; c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; }
    return c;
  }
  insertBefore(c) { return this.appendChild(c); }
  addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener(t, fn) {
    const l = this._listeners[t] || [];
    const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1);
  }
  dispatch(t, ev) { (this._listeners[t] || []).slice().forEach(fn => fn(ev || {})); }
  setAttribute() { }
  getAttribute() { return null; }
  focus() { }
  blur() { }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 1280, height: 720 }; }
  getContext(kind) {
    if (kind !== '2d') return null;
    if (!this._ctx2d) this._ctx2d = make2d(this);
    return this._ctx2d;
  }
}

class FakeDoc {
  constructor() {
    this.head = new FakeEl('head');
    this.body = new FakeEl('body');
    this.documentElement = new FakeEl('html');
    this.byId = {};
    this._listeners = {};
    this.pointerLockElement = null;
  }
  createElement(t) { return new FakeEl(t); }
  createElementNS(ns, t) { return this.createElement(t); }
  createTextNode(t) { const e = new FakeEl('#text'); e.textContent = t; return e; }
  getElementById(id) { return this.byId[id] || null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener() { }
  exitPointerLock() { this.pointerLockElement = null; }
}
const doc = new FakeDoc();
const hudEl = doc.createElement('div'); hudEl.id = 'hud'; doc.byId['hud'] = hudEl;
const viewEl = doc.createElement('canvas'); viewEl.id = 'view'; doc.byId['view'] = viewEl;
doc.body.appendChild(hudEl);

/* ---------------- fake window ---------------- */
const windowListeners = {};
const store = {};
const localStorage = {
  getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
  setItem(k, v) { store[k] = String(v); },
  removeItem(k) { delete store[k]; },
  clear() { for (const k in store) delete store[k]; }
};
const errors = [];
const sandbox = {
  console: {
    log: (...a) => console.log(...a),
    warn: (...a) => console.warn(...a),
    error: (...a) => { errors.push(a.map(x => String(x && (x.stack || x.message || x))).join(' ')); }
  },
  setTimeout, clearTimeout,
  setInterval: () => 0, clearInterval: () => { },
  performance: { now: () => Date.now() },
  document: doc,
  devicePixelRatio: 1,
  navigator: { userAgent: 'node-self-hud', language: 'zh-CN' },
  location: { href: 'file:///self_hud.js' },
  innerWidth: 1280, innerHeight: 720,
  localStorage,
  requestAnimationFrame: () => 0, cancelAnimationFrame: () => { },
  addEventListener(t, fn) { (windowListeners[t] = windowListeners[t] || []).push(fn); },
  removeEventListener() { },
  AudioContext: undefined, webkitAudioContext: undefined
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.self = sandbox;

const ctx = vm.createContext(sandbox);
for (const f of ['core.js', 'hud.js']) {
  const p = path.join(ROOT, 'src', f);
  vm.runInContext(fs.readFileSync(p, 'utf8'), ctx, { filename: 'src/' + f });
}
const CS = sandbox.CS;

/* ---------------- fake modules / game ---------------- */
function fakeActor(id, team, isBot, name) {
  return {
    id, name, team, isBot,
    pos: { x: -12 + id * 2, y: 0, z: team === 'T' ? -18 : 18 },
    vel: { x: 0, y: 0, z: 0 }, yaw: team === 'T' ? 0 : Math.PI, pitch: 0.1,
    radius: 0.36, height: 1.75, eyeHeight: 1.62, targetHeight: 1.75,
    crouching: false, walking: false, onGround: true, frozen: false,
    health: 100, armor: 0, helmet: false, alive: true, money: 800,
    weapon: null, slots: { primary: null, secondary: 'usp', knife: true },
    grenades: { he: id === 0 ? 1 : 0, flash: 0, smoke: 0, molly: 0, decoy: 0 },
    selectedGrenade: null,
    kills: id * 2, deaths: id, assists: 0,
    hasBomb: team === 'T' && id === 5, hasKit: false,
    flashUntil: 0, flashStrength: 0,
    intent: { moveX: 0, moveZ: 0, wantFire: false, wantReload: false, wantSlot: null, aimYaw: 0, aimPitch: 0, wantJump: false, wantCrouch: false, wantWalk: false, wantUse: false, targetId: null, wantGrenade: null, grenadeUnderhand: false },
    ai: {}
  };
}
const actors = [fakeActor(0, 'CT', false, 'YOU')];
for (let i = 1; i <= 4; i++) actors.push(fakeActor(i, 'CT', true, 'CT' + i));
for (let i = 5; i <= 9; i++) actors.push(fakeActor(i, 'T', true, 'T' + i));
const player = actors[0];

const AI_CALLS = { startMatch: 0, requestLock: 0, pause: 0, resume: 0, toMenu: 0, buy: 0, audioInit: 0, setVolume: 0, setPixelScale: 0 };
const game = {
  state: 'menu', paused: false, time: 0, difficulty: 2,
  actors, player,
  round: {
    phase: 'live', timer: 115, num: 3, scoreT: 3, scoreCT: 5,
    bombPlanted: false, bombTimer: 0, winner: null, reason: '',
    plantProgress: 0, defuseProgress: 0, matchOver: false
  },
  bomb: { planted: false, pos: { x: 10, y: 0, z: 10 }, carrier: null, dropped: null, timer: 0 },
  lastDamage: null,
  startMatch(opts) { AI_CALLS.startMatch++; this.state = 'playing'; if (CS.HUD.setMenu) CS.HUD.setMenu(null); },
  requestLock() { AI_CALLS.requestLock++; },
  pause() { AI_CALLS.pause++; if (this.state === 'playing') this.state = 'paused'; if (CS.HUD.setMenu) CS.HUD.setMenu('pause'); },
  resume() { AI_CALLS.resume++; this.state = 'playing'; if (CS.HUD.setMenu) CS.HUD.setMenu(null); },
  toMenu() { AI_CALLS.toMenu++; this.state = 'menu'; if (CS.HUD.setMenu) CS.HUD.setMenu('main'); },
  canBuy() { return this.round.phase === 'freeze' || (this.round.phase === 'live' && this.round.timer > 95); },
  buy(a, id) { AI_CALLS.buy++; return { ok: true, msg: '已购买 ' + id }; },
  bombInfo() {
    return {
      planted: this.round.bombPlanted,
      timer: this.round.bombTimer,
      pos: this.bomb.pos,
      carrier: this.bomb.carrier,
      dropped: this.bomb.dropped
    };
  },
  teamAlive(team) { return actors.filter(a => a.team === team && a.alive).length; },
  damage(target, amount, opts) {
    if (!target) return 0;
    target.health = Math.max(0, target.health - amount);
    return amount;
  },
  actorSite(a) {
    for (const k in CS.MAP.sites) {
      const s = CS.MAP.sites[k];
      if (Math.hypot(a.pos.x - s.center.x, a.pos.z - s.center.z) <= s.plantRadius) return k;
    }
    return null;
  }
};

CS.MAP = {
  name: 'fake_inferno',
  bounds: { min: { x: -32, y: -3, z: -30 }, max: { x: 32, y: 14, z: 30 } },
  solids: [
    { x: 0, y: -0.5, z: 0, w: 64, h: 1, d: 60, color: 0x6f6455 },
    { x: 0, y: 2.6, z: -30, w: 64, h: 6, d: 1, color: 0x8d8677 },
    { x: 0, y: 2.6, z: 30, w: 64, h: 6, d: 1, color: 0x8d8677 },
    { x: -32, y: 2.6, z: 0, w: 1, h: 6, d: 60, color: 0x8d8677 },
    { x: 32, y: 2.6, z: 0, w: 1, h: 6, d: 60, color: 0x8d8677 },
    { x: 10, y: 0.6, z: 8, w: 2, h: 1.2, d: 2, color: 0x9a7444 },
    { x: -14, y: 0.6, z: -6, w: 3, h: 1.2, d: 3, color: 0x9a7444 }
  ],
  decor: [],
  spawns: {
    T: [{ x: 0, y: 0, z: -26, yaw: 0 }],
    CT: [{ x: 0, y: 0, z: 26, yaw: Math.PI }]
  },
  sites: {
    A: { center: { x: 18, y: 0, z: 14 }, plantRadius: 4.5, label: 'A' },
    B: { center: { x: -18, y: 0, z: -4 }, plantRadius: 4.5, label: 'B' }
  },
  buyzones: { T: { center: { x: 0, y: 0, z: -26 }, radius: 9 }, CT: { center: { x: 0, y: 0, z: 26 }, radius: 9 } },
  nav: { nodes: [], links: [] },
  callouts: [],
  lights: { sun: { x: 0.5, y: 0.8, z: 0.3 }, ambient: 0.55 },
  sky: 0x1a1f2b
};
CS.Weapons = {
  DEFS: {
    knife: { id: 'knife', name: 'Knife', slot: 'knife', price: 0 },
    glock: { id: 'glock', name: 'Glock-18', slot: 'secondary', price: 200, mag: 20 },
    deagle: { id: 'deagle', name: 'Desert Eagle', slot: 'secondary', price: 700, mag: 7 },
    mp9: { id: 'mp9', name: 'MP9', slot: 'primary', price: 1250, mag: 30 },
    ak47: { id: 'ak47', name: 'AK-47', slot: 'primary', price: 2700, mag: 30 },
    m4a4: { id: 'm4a4', name: 'M4A4', slot: 'primary', price: 3100, mag: 30 },
    nova: { id: 'nova', name: 'Nova', slot: 'primary', price: 1050, mag: 8 },
    awp: { id: 'awp', name: 'AWP', slot: 'primary', price: 4750, mag: 10 }
  },
  DEF_ORDER: ['glock', 'deagle', 'mp9', 'ak47', 'm4a4', 'nova', 'awp'],
  hudInfo(a) {
    const w = a.weapon;
    if (!w) return { name: '-', ammo: 0, reserve: 0, reloading: false, progress: 0 };
    return { name: w.def.name, ammo: w.ammo, reserve: w.reserve, reloading: w.reloading > 0, progress: 0 };
  },
  spreadOf(a) { return a.weapon ? 0.05 : 0; },
  getDef(id) { return this.DEFS[id] || null; }
};
CS.Nades = {
  PRICES: { he: 300, flash: 200, smoke: 300, molly: 400, decoy: 50 },
  hudInfo(a) { return { selected: a.selectedGrenade, counts: a.grenades }; },
  sightBlocked() { return false; },
  activeSmokes() { return []; }
};
CS.Audio = {
  init() { AI_CALLS.audioInit++; },
  play() { },
  setVolume(v) { AI_CALLS.setVolume++; },
  getVolume() { return 0.6; }
};
// give the player a weapon so ammo / crosshair read real data
player.weapon = { id: 'ak47', def: CS.Weapons.DEFS.ak47, ammo: 30, reserve: 90, reloading: 0, spread: 0.01, kick: 0, zoom: 0 };
CS.Game = game;

/* ---------------- helpers ---------------- */
function fireKey(type, key) {
  const ev = {
    key, code: key, keyCode: 0,
    preventDefault() { }, stopPropagation() { }, stopImmediatePropagation() { }
  };
  (windowListeners[type] || []).slice().forEach(fn => fn(ev));
}
function findStartButton() {
  const box = CS.HUD._els.main.children[0];
  for (const c of box.children) if (c.className && c.className.indexOf('hud-main-start') >= 0) return c;
  return box.children[3];
}
function txt(el) { return el ? el.textContent : '(missing)'; }
function isShown(el) { return !!el && el.style.display !== 'none'; }

/* =====================================================================
   1. helpers
   ===================================================================== */
section('helpers');
ok('formatTime 115 -> 1:55', CS.HUD.formatTime(115) === '1:55', CS.HUD.formatTime(115));
ok('formatTime 9 -> 0:09', CS.HUD.formatTime(9) === '0:09', CS.HUD.formatTime(9));
ok('formatTime 0 -> 0:00', CS.HUD.formatTime(0) === '0:00', CS.HUD.formatTime(0));
ok('formatTime -5 -> 0:00', CS.HUD.formatTime(-5) === '0:00', CS.HUD.formatTime(-5));
ok('formatTime 60 -> 1:00', CS.HUD.formatTime(60) === '1:00', CS.HUD.formatTime(60));
ok('roundNum({num:7}) === 7', CS.HUD.roundNum({ num: 7 }) === 7);
ok('roundNum(null) === 1', CS.HUD.roundNum(null) === 1);
ok('roundNum({num:0}) === 1', CS.HUD.roundNum({ num: 0 }) === 1);
ok('roundAnnounce(3)', CS.HUD.roundAnnounce(3) === 'ROUND 3 — CT vs T', CS.HUD.roundAnnounce(3));
ok('settings object shape', typeof CS.HUD.settings.sensitivity === 'number' &&
  typeof CS.HUD.settings.pixelScale === 'number' &&
  typeof CS.HUD.settings.volume === 'number' &&
  typeof CS.HUD.settings.difficulty === 'number' &&
  typeof CS.HUD.settings.showFps === 'boolean');

/* =====================================================================
   2. init / DOM creation
   ===================================================================== */
section('init / DOM');
const els = CS.HUD._els;
ok('init idempotent (no throw)', !!els);
ok('style injected into <head>', doc.head.children.length >= 1 && doc.head.children[0].tagName === 'STYLE' && String(doc.head.children[0].textContent).length > 500);
ok('root #hud populated', hudEl.children.length >= 10, 'children=' + hudEl.children.length);
ok('in-game layer', !!els.game);
ok('radar canvas 180x180', !!els.radar && els.radar.width === 180 && els.radar.height === 180);
ok('top bar score/timer', !!els.tScore && !!els.ctScore && !!els.timer);
ok('vitals (hp/armor/money)', !!els.hpVal && !!els.armorVal && !!els.money);
ok('ammo', !!els.ammo && !!els.reserve && !!els.weaponName);
ok('killfeed container', !!els.feed);
ok('crosshair', !!els.cross);
ok('hitmarker', !!els.hitmarker);
ok('damage arcs pool', !!els.dmgPool && els.dmgPool.length >= 4);
ok('flash overlays', !!els.flash && !!els.flashRed);
ok('death overlay', !!els.death && !!els.deathTitle);
ok('main menu screen', !!els.main && !!els.settings && !!els.help);
ok('buy menu screen', !!els.buy && !!els.buyList);
ok('pause screen', !!els.pause);
ok('scoreboard screen', !!els.score);
ok('match end screen', !!els.matchEnd);
ok('main menu initially visible', isShown(els.main));
ok('isMenuOpen() true on main menu', CS.HUD.isMenuOpen() === true);
ok('no init errors', errors.length === 0, errors.join(' | '));

/* =====================================================================
   3. start flow (main menu button)
   ===================================================================== */
section('start flow');
findStartButton().dispatch('click', {});
ok('Start calls CS.Audio.init', AI_CALLS.audioInit >= 1);
ok('Start calls CS.Game.startMatch', AI_CALLS.startMatch >= 1);
ok('Start calls CS.Game.requestLock', AI_CALLS.requestLock >= 1);
ok('main menu hidden after start', !isShown(els.main));
ok('isMenuOpen() false while playing', CS.HUD.isMenuOpen() === false);
ok('in-game layer visible', isShown(els.game));

/* =====================================================================
   4. 60 update frames with fake game
   ===================================================================== */
section('update 60 frames');
for (let i = 0; i < 60; i++) {
  game.round.timer = 115 - i / 60;
  CS.HUD.update(1 / 60);
}
ok('60 frames: no runtime errors', errors.length === 0, errors.join(' | '));
ok('hp text updated', txt(els.hpVal) === '100', txt(els.hpVal));
ok('armor text updated', txt(els.armorVal) === '0', txt(els.armorVal));
ok('money text updated', txt(els.money) === '$800', txt(els.money));
ok('ammo text updated', txt(els.ammo) === '30', txt(els.ammo));
ok('reserve text updated', txt(els.reserve) === '/ 90', txt(els.reserve));
ok('weapon name updated', txt(els.weaponName) === 'AK-47', txt(els.weaponName));
ok('round timer MM:SS', txt(els.timer) === '1:55', txt(els.timer));
ok('T score', txt(els.tScore) === '3', txt(els.tScore));
ok('CT score', txt(els.ctScore) === '5', txt(els.ctScore));
ok('kill counter text', txt(els.kd).indexOf('K 0') === 0, txt(els.kd));
ok('radar drew to 2d canvas', !!els.radar._ctx2d && els.radar._ctx2d.calls > 0, els.radar._ctx2d ? String(els.radar._ctx2d.calls) : 'no ctx');
ok('radar has static cached layer', !!els.radar && !!els.radar._ctx2d);
ok('game state untouched by HUD', player.health === 100 && player.money === 800 && player.alive === true);

/* =====================================================================
   5. feedback / banners
   ===================================================================== */
section('feedback & banners');
CS.HUD.hitmarker(true);
CS.HUD.update(1 / 60);
ok('hitmarker visible', isShown(els.hitmarker));
ok('headshot hitmarker red class', String(els.hitmarker.className).indexOf('hud-hs') >= 0, els.hitmarker.className);
CS.HUD.flash(0.6, [0.75, 0.03, 0.03]);
CS.HUD.update(1 / 60);
ok('damage red flash overlay', els.flashRed.style.opacity !== '0' && isShown(els.flashRed) && parseFloat(els.flashRed.style.opacity) > 0);
CS.HUD.flash(0.8, [1, 1, 1]);
CS.HUD.update(1 / 60);
ok('white flash overlay', parseFloat(els.flash.style.opacity) > 0, els.flash.style.opacity);
CS.HUD.setResult('反恐精英获胜\n炸弹已拆除');
CS.HUD.update(1 / 60);
ok('result banner text', txt(els.result).indexOf('炸弹已拆除') >= 0, txt(els.result));
ok('result banner visible', isShown(els.result));
CS.HUD.notify('炸弹已安放！');
CS.HUD.update(1 / 60);
ok('notify visible', isShown(els.notify) && txt(els.notify) === '炸弹已安放！');
CS.HUD.notify('');
CS.HUD.update(1 / 60);
ok('notify cleared', !isShown(els.notify));
CS.HUD.hint('按住 E 拆除炸弹 (10s)');
CS.HUD.update(1 / 60);
ok('interaction hint', isShown(els.hint) && txt(els.hint).indexOf('拆除') >= 0);
CS.HUD.hint('');
CS.HUD.update(1 / 60);
ok('hint cleared', !isShown(els.hint));

section('damage direction');
const dmgReturn = CS.Game.damage(player, 10, { attacker: actors[5], dir: { x: 0, y: 0, z: 1 } });
CS.HUD.update(1 / 60);
ok('damage hook preserves return value', dmgReturn === 10, String(dmgReturn));
ok('damage direction arc visible', els.dmgPool.some(d => isShown(d.el)));
ok('damage hook does not break game state', player.health === 90, String(player.health));
player.health = 100;
CS.HUD.update(1 / 60);

section('killfeed');
CS.HUD.killfeed(actors[5], player, 'AK-47', true);
CS.HUD.update(1 / 60);
ok('killfeed row appended', els.feed.children.length === 1, String(els.feed.children.length));
ok('killfeed contains HS', txt(els.feed.children[0]).indexOf('HS') >= 0, txt(els.feed.children[0]));
for (let i = 0; i < 8; i++) CS.HUD.killfeed(actors[5], actors[1 + (i % 3)], 'AWP', false);
ok('killfeed capped at 6', els.feed.children.length <= 6, String(els.feed.children.length));

section('death screen');
player.alive = false;
player.health = 0;
CS.HUD.update(1 / 60);
ok('death overlay visible', isShown(els.death));
ok('death names killer', txt(els.deathTitle).indexOf('T5') >= 0, txt(els.deathTitle));
player.alive = true; player.health = 100;

/* =====================================================================
   6. menu toggles / input ownership
   ===================================================================== */
section('menus & input');
CS.HUD.setMenu('buy');
ok('setMenu(buy) -> isMenuOpen true', CS.HUD.isMenuOpen() === true);
ok('buy screen visible', isShown(els.buy));
ok('buy pauses the game', AI_CALLS.pause >= 1);
ok('buy menu has categories', els.buyCats.children.length === 6, String(els.buyCats.children.length));
ok('buy menu has items', els.buyList.children.length > 0, String(els.buyList.children.length));
CS.HUD.setMenu(null);
ok('setMenu(null) -> isMenuOpen false', CS.HUD.isMenuOpen() === false);
ok('buy screen hidden', !isShown(els.buy));

fireKey('keydown', 'b');
ok('B opens buy menu', CS.HUD.isMenuOpen() === true && isShown(els.buy));
fireKey('keydown', 'Escape');
ok('Esc closes buy menu', CS.HUD.isMenuOpen() === false);

fireKey('keydown', 'Tab');
ok('Tab opens scoreboard', CS.HUD.isMenuOpen() === true && isShown(els.score));
ok('scoreboard has both teams', els.scoreBody.children.length === 2, String(els.scoreBody.children.length));
fireKey('keyup', 'Tab');
ok('release Tab closes scoreboard', CS.HUD.isMenuOpen() === false && !isShown(els.score));

fireKey('keydown', 'Escape');
ok('Esc opens pause menu', CS.HUD.isMenuOpen() === true && isShown(els.pause));
ok('pause() called', AI_CALLS.pause >= 2);
fireKey('keydown', 'Escape');
ok('Esc resumes from pause', CS.HUD.isMenuOpen() === false);
ok('resume() called', AI_CALLS.resume >= 1);

CS.HUD.setMenu('matchEnd');
ok('setMenu(matchEnd) -> isMenuOpen true', CS.HUD.isMenuOpen() === true && isShown(els.matchEnd));
ok('match end shows score', txt(els.meScore).indexOf('CT 5') >= 0, txt(els.meScore));
// regression: externally opened match end must NOT auto-close on the next freeze/update ticks
CS.HUD.update(1 / 60);
CS.HUD.update(1 / 60);
ok('externally opened matchEnd stays visible across updates', isShown(els.matchEnd) && CS.HUD.isMenuOpen() === true);
CS.HUD.setMenu(null);
ok('setMenu(null) closes matchEnd', CS.HUD.isMenuOpen() === false);
// verdict must come from a real winner, not a 0-0 / tied debug score
game.round.scoreT = 0; game.round.scoreCT = 0; game.round.winner = null;
CS.HUD.setMenu('matchEnd');
CS.HUD.update(1 / 60);
ok('tied match-end hides verdict', !isShown(els.meVerdict) || txt(els.meVerdict) === '', txt(els.meVerdict));
CS.HUD.setMenu(null);
game.round.scoreT = 3; game.round.scoreCT = 5;

CS.HUD.setMenu('main');
ok('setMenu(main) -> isMenuOpen true', CS.HUD.isMenuOpen() === true && isShown(els.main));
ok('main menu hides in-game layer', !isShown(els.game));
CS.HUD.setMenu(null);

/* =====================================================================
   7. round flow banners
   ===================================================================== */
section('round flow');
game.round.phase = 'freeze'; game.round.timer = 3; game.round.num = 4; game.round.scoreT = 4; game.round.scoreCT = 6;
CS.HUD.update(1 / 60);
ok('round start announce visible', isShown(els.announce) && txt(els.announce).indexOf('ROUND 4') >= 0, txt(els.announce));
game.round.phase = 'live'; game.round.timer = 100;
CS.HUD.update(1 / 60);
game.round.phase = 'end'; game.round.timer = 5; game.round.winner = 'CT'; game.round.reason = '炸弹已拆除';
CS.HUD.update(1 / 60);
ok('round result banner on end', isShown(els.result) && txt(els.result).indexOf('反恐精英') >= 0, txt(els.result));
game.round.matchOver = true; game.round.phase = 'over'; game.state = 'matchover';
CS.HUD.update(1 / 60);
ok('match end screen on match over', isShown(els.matchEnd));
ok('match end final score', txt(els.meScore).indexOf('6') >= 0, txt(els.meScore));
CS.HUD.setMenu(null);
game.round.matchOver = false; game.round.phase = 'live'; game.round.winner = null;
game.state = 'playing';
CS.HUD.update(1 / 60);

/* =====================================================================
   8. update without CS.Game
   ===================================================================== */
section('bomb banner + timer band');
game.round.bombPlanted = true;
game.round.bombTimer = 32.4;
CS.HUD.update(1 / 60);
ok('bomb warning visible', isShown(els.bombWarn));
ok('bomb timer visible in C4 band', isShown(els.bombTimer) && txt(els.bombTimer).indexOf('C4') === 0, txt(els.bombTimer));
ok('bomb timer formats seconds', txt(els.bombTimer).indexOf('0:33') >= 0, txt(els.bombTimer));
game.round.bombPlanted = false;
CS.HUD.update(1 / 60);
ok('bomb banner hidden when not planted', !isShown(els.bombWarn) && !isShown(els.bombTimer));

section('fps fallback');
try { if (CS.Perf) CS.Perf.fps = 0; } catch (e) { }
CS.HUD.settings.showFps = true;
for (var fi = 0; fi < 40; fi++) CS.HUD.update(1 / 60);
var fpsNum = parseInt(String(txt(els.fps)).replace('FPS ', ''), 10);
ok('FPS fallback computes > 0 when CS.Perf.fps is 0', fpsNum > 0, txt(els.fps));

section('no-game guard');
const savedGame = CS.Game;
CS.Game = null;
let noGameErr = false;
try { for (let i = 0; i < 5; i++) CS.HUD.update(1 / 60); } catch (e) { noGameErr = true; }
CS.Game = savedGame;
ok('update survives CS.Game == null', !noGameErr);

/* =====================================================================
   9. settings persistence
   ===================================================================== */
section('settings persistence');
const settingsRef = CS.HUD.settings;
CS.HUD.settings.sensitivity = 1.7;
CS.HUD.settings.pixelScale = 5;
CS.HUD.settings.volume = 0.25;
CS.HUD.settings.difficulty = 3;
CS.HUD.settings.showFps = false;
CS.HUD.saveSettings();
ok('settings object identity stable', CS.HUD.settings === settingsRef);
let parsed = null;
try { parsed = JSON.parse(store['cs_inferno_settings']); } catch (e) { parsed = null; }
ok('settings saved to localStorage', !!parsed && parsed.sensitivity === 1.7 && parsed.pixelScale === 5 && parsed.volume === 0.25 && parsed.difficulty === 3 && parsed.showFps === false,
  JSON.stringify(parsed));
// reload into a fresh value map through the public load helper
store['cs_inferno_settings'] = JSON.stringify({ sensitivity: 0.5, pixelScale: 2, volume: 0.1, difficulty: 1, showFps: true });
CS.HUD.loadSettings();
ok('settings load from localStorage', CS.HUD.settings.sensitivity === 0.5 && CS.HUD.settings.pixelScale === 2 && CS.HUD.settings.difficulty === 1);
CS.HUD.saveSettings();

/* =====================================================================
   summary
   ===================================================================== */
const total = pass + fail;
console.log('\n========================================');
console.log('HUD SELF TEST: ' + pass + '/' + total + ' PASS, ' + fail + ' FAIL');
if (fail) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1); }
console.log('ALL PASS');
process.exit(0);
