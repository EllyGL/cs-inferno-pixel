/* =========================================================================
   hud.js — pixel-art game UI: in-game HUD, radar, killfeed, banners,
   scoreboard, buy menu, main menu / settings / help / pause / match end.
   Owner: HUD (CONTRACT.md section 9).  Pure DOM/CSS + one 2D canvas radar.
   No external resources.  Never mutates game state (read-only).
   ========================================================================= */
(function (CS) {
'use strict';
if (!CS) { try { console.error('[hud] CS namespace missing'); } catch (e) { } return; }
var win = window;
var doc = win.document;

var HUD = CS.HUD = CS.HUD || {};

/* =========================================================================
   0. settings (stable object; game.js reads CS.HUD.settings every frame)
   ========================================================================= */
var SETTINGS_KEY = 'cs_inferno_settings';
var DEFAULTS = { sensitivity: 1, pixelScale: 4, volume: 0.6, difficulty: 2, showFps: true };
var settings = HUD.settings = HUD.settings || {};
(function () {
  for (var k in DEFAULTS) if (settings[k] === undefined) settings[k] = DEFAULTS[k];
  settings.sensitivity = clampNum(Number(settings.sensitivity), 0.2, 3.0, DEFAULTS.sensitivity);
  settings.pixelScale = Math.round(clampNum(Number(settings.pixelScale), 2, 6, DEFAULTS.pixelScale));
  settings.volume = clampNum(Number(settings.volume), 0, 1, DEFAULTS.volume);
  settings.difficulty = Math.round(clampNum(Number(settings.difficulty), 1, 3, DEFAULTS.difficulty));
  settings.showFps = settings.showFps !== false;
})();

var COLOR_T = '#d8a24a';
var COLOR_CT = '#6fa8d8';
var COLOR_HP = '#8fd35a';
var COLOR_RED = '#e0524a';

/* debug/QA query hooks (harmless in normal play; used by screenshot tooling):
   &buycat=pistol|smg|rifle|shotgun|gear|nade opens the buy menu on that tab */
var DEV = { buyCat: null, hudFps: -1, demo: null };
try {
  var dq = (win.location && win.location.search) || '';
  var dm = /[?&]buycat=([a-zA-Z_]+)/.exec(dq);
  if (dm) DEV.buyCat = String(dm[1]).toLowerCase();
  var df = /[?&]hudfps=(\d+)/.exec(dq);
  if (df) DEV.hudFps = Number(df[1]);
  /* visual QA only: force a banner band without touching game state */
  var dd = /[?&]huddemo=(bomb|announce|result)/.exec(dq);
  if (dd) DEV.demo = dd[1];
} catch (e) { }

/* =========================================================================
   1. tiny utils
   ========================================================================= */
function clampNum(v, a, b, d) {
  if (typeof v !== 'number' || !isFinite(v)) v = d;
  return v < a ? a : (v > b ? b : v);
}
function num(v, d) {
  v = Number(v);
  return isFinite(v) ? v : (d === undefined ? 0 : d);
}
function realNow() {
  var p = win.performance;
  if (p && typeof p.now === 'function') return p.now() / 1000;
  return Date.now() / 1000;
}
function fmtTime(sec) {
  sec = num(sec, 0);
  if (sec < 0) sec = 0;
  sec = Math.ceil(sec);
  var m = Math.floor(sec / 60), s = sec % 60;
  return m + ':' + (s < 10 ? '0' : '') + s;
}
function safe(fn, label) {
  try { return fn(); }
  catch (e) {
    var seen = safe._seen || (safe._seen = {});
    if (!seen[label]) {
      seen[label] = 1;
      try { console.error('[hud] ' + label, e && (e.stack || e.message || e)); } catch (_) { }
    }
    return null;
  }
}
function rgbCss(c) {
  if (!c) c = [1, 1, 1];
  var r = Math.round(clampNum(num(c[0], 1), 0, 1) * 255);
  var g = Math.round(clampNum(num(c[1], 1), 0, 1) * 255);
  var b = Math.round(clampNum(num(c[2], 1), 0, 1) * 255);
  return 'rgb(' + r + ',' + g + ',' + b + ')';
}
function teamClass(team) { return team === 'T' ? 't' : (team === 'CT' ? 'ct' : 'n'); }
function actorName(a) { return a && a.name ? String(a.name) : '?'; }
function isRedColor(c) {
  if (!c || !c.length) return false;
  return num(c[0]) > 0.45 && num(c[0]) > num(c[1]) * 1.8 && num(c[0]) > num(c[2]) * 1.8;
}

/* =========================================================================
   2. module state
   ========================================================================= */
var booted = false;
var root = null;
var styleEl = null;
var els = {};
var cache = {};
var hudNow = 0;

var ui = { main: false, settings: false, help: false, buy: false, pause: false, scoreboard: false, roundEnd: false, matchEnd: false };
var menuBack = 'main';
var state = {
  started: false,
  prevPhase: '',
  prevNum: 0,
  prevBomb: false,
  matchShown: false,
  buyPaused: false,
  pendingPixel: false,
  lastHealth: -1,
  lastMoney: -1,
  lastKiller: '',
  lastRoundResult: '',
  buyMsgUntil: 0,
  hitUntil: 0,
  hitHead: false,
  resultUntil: 0,
  announceUntil: 0,
  notifyUntil: 0,
  roundEndUntil: 0,
  moneyFlashUntil: 0,
  inferUse: 0
};

/* =========================================================================
   3. CSS (one injected <style>, pixel-art language)
   ========================================================================= */
var CSS = [
  '#hud{position:absolute;inset:0;pointer-events:none;user-select:none;-webkit-user-select:none;font-family:Consolas,"Courier New",monospace;font-size:12px;line-height:1.15;color:#e8e8e8;text-shadow:1px 1px 0 rgba(0,0,0,.85);z-index:5}',
  '#hud *{box-sizing:border-box;image-rendering:pixelated;image-rendering:crisp-edges}',
  '.hud-game{position:absolute;inset:0;display:none;pointer-events:none}',
  /* crosshair */
  '.hud-cross{position:absolute;left:50%;top:50%;width:0;height:0;display:none;z-index:8}',
  '.hud-cross-l{position:absolute;left:0;top:0;background:#d9ffd0;box-shadow:0 0 0 1px rgba(0,0,0,.95),0 0 4px rgba(0,0,0,.75)}',
  '.hud-cl-t{width:2px;height:8px;transform:translate(-1px,calc(-8px - var(--gap,5px)))}',
  '.hud-cl-b{width:2px;height:8px;transform:translate(-1px,var(--gap,5px))}',
  '.hud-cl-l{width:8px;height:2px;transform:translate(calc(-8px - var(--gap,5px)),-1px)}',
  '.hud-cl-r{width:8px;height:2px;transform:translate(var(--gap,5px),-1px)}',
  '.hud-cl-dot{width:2px;height:2px;transform:translate(-1px,-1px)}',
  /* top score / clock strip */
  '.hud-top{position:absolute;left:50%;top:8px;transform:translateX(-50%);display:flex;align-items:stretch;gap:8px;z-index:12}',
  '.hud-team{background:rgba(8,11,16,.82);border:2px solid #1d2530;padding:3px 8px 4px;min-width:96px}',
  '.hud-team-t{border-color:#5b4a24}',
  '.hud-team-ct{border-color:#243a50}',
  '.hud-team-name{font-size:13px;font-weight:bold;letter-spacing:3px;color:#8f9aa8;line-height:1}',
  '.hud-team-t .hud-team-name{color:#d8a24a}',
  '.hud-team-ct .hud-team-name{color:#6fa8d8}',
  '.hud-team-score{font-size:21px;font-weight:bold;line-height:1.05}',
  '.hud-team-t .hud-team-score{color:#d8a24a}',
  '.hud-team-ct .hud-team-score{color:#6fa8d8}',
  '.hud-dots{margin-top:2px;height:7px;white-space:nowrap;font-size:0}',
  '.hud-dot{display:inline-block;width:6px;height:6px;margin-right:2px;background:#d8a24a;border:1px solid rgba(0,0,0,.7)}',
  '.hud-team-ct .hud-dot{background:#6fa8d8}',
  '.hud-team-t .hud-dot-dead{background:#3a3325}',
  '.hud-team-ct .hud-dot-dead{background:#23303d}',
  '.hud-pips{margin-top:3px;height:5px;white-space:nowrap;font-size:0}',
  '.hud-pip{display:inline-block;width:4px;height:5px;margin-right:1px;background:#232a34}',
  '.hud-team-t .hud-pip-on{background:#d8a24a}',
  '.hud-team-ct .hud-pip-on{background:#6fa8d8}',
  '.hud-clock{background:rgba(8,11,16,.86);border:2px solid #1d2530;padding:2px 12px;text-align:center;min-width:118px}',
  '.hud-round-lbl{font-size:10px;color:#8f9aa8;letter-spacing:1px;height:12px}',
  '.hud-timer{font-size:22px;font-weight:bold;letter-spacing:1px}',
  /* radar */
  '.hud-radar{position:absolute;left:12px;top:12px;width:180px;height:180px;z-index:11;background:#0a0e13;border:2px solid #26303c;box-shadow:0 0 0 1px #000,inset 0 0 18px rgba(0,0,0,.75)}',
  '.hud-radar canvas{display:block;width:180px;height:180px;image-rendering:pixelated}',
  /* vitals (bottom-left) */
  '.hud-vitals{position:absolute;left:12px;bottom:12px;z-index:12;display:flex;flex-direction:column;gap:3px}',
  '.hud-stat{display:flex;align-items:center;gap:6px;background:rgba(8,11,16,.8);border:2px solid #1d2530;padding:2px 8px;min-width:168px}',
  '.hud-stat-val{font-size:18px;font-weight:bold;letter-spacing:1px;min-width:40px}',
  '.hud-stat-lbl{font-size:10px;color:#8f9aa8;letter-spacing:1px;margin-left:auto}',
  '.hud-hp-low{color:#ff6a4a}',
  '.hud-hp-mid{color:#ffd26a}',
  '.hud-hp-ok{color:#e8e8e8}',
  '.hud-icon{width:14px;height:14px;position:relative;flex:0 0 auto;border:2px solid rgba(0,0,0,.7)}',
  '.hud-icon-hp{background:#8fd35a}',
  '.hud-icon-hp:before{content:"";position:absolute;left:2px;top:5px;width:6px;height:2px;background:#1c3313}',
  '.hud-icon-hp:after{content:"";position:absolute;left:4px;top:3px;width:2px;height:6px;background:#1c3313}',
  '.hud-icon-armor{background:#6fa8d8}',
  '.hud-icon-armor:before{content:"";position:absolute;left:2px;top:2px;width:6px;height:6px;background:rgba(18,36,54,.85)}',
  '.hud-helmet{display:none;color:#6fa8d8;font-size:10px;border:1px solid #6fa8d8;padding:0 2px;letter-spacing:1px}',
  '.hud-money-row{display:flex;align-items:center;gap:10px;background:rgba(8,11,16,.8);border:2px solid #1d2530;padding:2px 8px;min-width:168px}',
  '.hud-money{color:#9be08f;font-size:18px;font-weight:bold;letter-spacing:1px}',
  '.hud-money.hud-gain{color:#bfffb0}',
  '.hud-money.hud-spend{color:#ffb08a}',
  '.hud-kd{color:#a4b0be;font-size:11px;margin-left:auto;letter-spacing:1px}',
  /* ammo (bottom-right) */
  '.hud-ammo{position:absolute;right:12px;bottom:12px;text-align:right;z-index:12;background:rgba(8,11,16,.8);border:2px solid #1d2530;padding:3px 10px;min-width:176px}',
  '.hud-weapon{font-size:11px;color:#cfd6df;letter-spacing:2px;min-height:13px}',
  '.hud-ammo-row{display:flex;justify-content:flex-end;align-items:baseline;gap:6px}',
  '.hud-ammo-mag{font-size:27px;font-weight:bold;line-height:1}',
  '.hud-ammo-res{font-size:14px;color:#8f9aa8}',
  '.hud-reload{font-size:11px;color:#ffd26a;display:none;letter-spacing:1px;animation:hudblink 1s steps(2) infinite}',
  '.hud-grenades{font-size:11px;color:#c8cdd6;margin-top:2px;min-height:13px;letter-spacing:1px;white-space:nowrap}',
  /* killfeed */
  '.hud-feed{position:absolute;right:12px;top:12px;width:360px;display:flex;flex-direction:column;align-items:flex-end;gap:2px;z-index:15}',
  '.hud-feed-row{background:rgba(6,8,12,.74);border-left:2px solid #3a4452;padding:1px 6px;font-size:12px;white-space:nowrap;animation:hudfeedin .16s steps(2)}',
  '.hud-feed-row.t{border-left-color:#d8a24a}',
  '.hud-feed-row.ct{border-left-color:#6fa8d8}',
  '@keyframes hudfeedin{from{opacity:0;transform:translateX(10px)}to{opacity:1;transform:none}}',
  '.hud-feed-k{font-weight:bold}',
  '.hud-n-t{color:#d8a24a}',
  '.hud-n-ct{color:#6fa8d8}',
  '.hud-n-n{color:#c8cdd6}',
  '.hud-feed-w{color:#9aa4b2}',
  '.hud-feed-hs{color:#ff6a4a;font-weight:bold}',
  /* notices */
  '.hud-announce{position:absolute;left:50%;top:82px;transform:translateX(-50%);font-size:22px;font-weight:bold;letter-spacing:3px;color:#eef4ff;display:none;z-index:16;text-shadow:2px 2px 0 #000,0 0 14px rgba(0,0,0,.9);white-space:nowrap;background:rgba(8,12,18,.62);border:2px solid rgba(120,150,190,.35);padding:2px 18px}',
  '.hud-result{position:absolute;left:50%;top:31%;transform:translateX(-50%);font-size:28px;font-weight:bold;letter-spacing:2px;color:#dbe6f5;display:none;text-align:center;z-index:17;text-shadow:3px 3px 0 #000,0 0 18px rgba(0,0,0,.95);white-space:pre-line;line-height:1.35;background:rgba(6,10,16,.62);border:2px solid rgba(130,160,200,.32);padding:8px 26px;min-width:420px}',
  '.hud-notify{position:absolute;left:50%;top:44%;transform:translateX(-50%);font-size:14px;color:#ffe8a8;display:none;z-index:16;background:rgba(6,8,12,.6);padding:3px 14px;border:1px solid #3a4452;white-space:nowrap}',
  '.hud-hint{position:absolute;left:50%;bottom:104px;transform:translateX(-50%);font-size:13px;color:#ffe9a8;display:none;z-index:16;background:rgba(6,8,12,.55);padding:2px 12px;border:1px solid rgba(120,100,50,.55);white-space:nowrap}',
  '.hud-bombwarn{position:absolute;left:50%;top:118px;transform:translateX(-50%);font-size:20px;font-weight:bold;letter-spacing:3px;color:#fff2ec;display:none;z-index:18;animation:hudbombpulse .7s steps(2) infinite;text-shadow:2px 2px 0 #000,0 0 10px rgba(0,0,0,.9);white-space:nowrap;background:rgba(150,10,4,.66);border:2px solid #ff4a30;padding:4px 22px;box-shadow:0 0 20px rgba(255,40,20,.55)}',
  '@keyframes hudbombpulse{0%,49%{background:rgba(160,12,4,.80);color:#fff;box-shadow:0 0 24px rgba(255,40,20,.75)}50%,100%{background:rgba(70,4,2,.42);color:#ffb3a0;box-shadow:0 0 8px rgba(255,40,20,.30)}}',
  '.hud-bombtimer{position:absolute;left:50%;top:162px;transform:translateX(-50%);display:none;font-size:26px;font-weight:bold;color:#ff5a48;letter-spacing:2px;z-index:18;background:rgba(24,4,4,.74);border:2px solid rgba(255,84,64,.5);padding:1px 18px;text-shadow:2px 2px 0 #000,0 0 10px rgba(0,0,0,.9);white-space:nowrap}',
  '@keyframes hudblink{0%,49%{opacity:1}50%,100%{opacity:.28}}',
  '.hud-progress{position:absolute;left:50%;bottom:136px;transform:translateX(-50%);width:270px;display:none;z-index:16}',
  '.hud-progress-label{font-size:11px;color:#dfe6ee;text-align:center;margin-bottom:2px;letter-spacing:1px}',
  '.hud-progress-track{height:10px;background:rgba(6,8,12,.85);border:2px solid #26303c;padding:1px}',
  '.hud-progress-fill{height:100%;width:0%;background:#d8a24a}',
  '.hud-death{position:absolute;left:0;right:0;top:62%;text-align:center;display:none;z-index:18;background:rgba(30,4,4,.42);padding:10px 0}',
  '.hud-death-title{font-size:24px;font-weight:bold;color:#ff6a5a;letter-spacing:3px;text-shadow:2px 2px 0 #000}',
  '.hud-death-sub{font-size:12px;color:#c8b6b0;margin-top:4px;letter-spacing:1px}',
  '.hud-fps{position:absolute;left:204px;top:14px;font-size:11px;color:#9be08f;display:none;z-index:12;letter-spacing:1px}',
  /* money popups */
  '.hud-popups{position:absolute;left:16px;bottom:122px;display:flex;flex-direction:column;gap:2px;z-index:14}',
  '.hud-pop{font-size:14px;font-weight:bold;color:#9be08f;text-shadow:1px 1px 0 #000;animation:hudpop 1.2s steps(3) forwards}',
  '.hud-pop.hud-pop-bad{color:#ff9a7a}',
  '@keyframes hudpop{0%{opacity:0;transform:translateY(6px)}15%{opacity:1;transform:none}72%{opacity:1}100%{opacity:0;transform:translateY(-12px)}}',
  /* feedback */
  '.hud-hitmarker{position:absolute;left:50%;top:50%;width:0;height:0;display:none;z-index:26}',
  '.hud-hm-line{position:absolute;width:8px;height:2px;background:#f2fff0;box-shadow:0 0 0 1px #000}',
  '.hud-hm-0{transform:translate(-11px,-11px) rotate(45deg)}',
  '.hud-hm-1{transform:translate(3px,-11px) rotate(-45deg)}',
  '.hud-hm-2{transform:translate(-11px,9px) rotate(-45deg)}',
  '.hud-hm-3{transform:translate(3px,9px) rotate(45deg)}',
  '.hud-hitmarker.hud-hs .hud-hm-line{background:#ff5a3a}',
  '.hud-dmg{position:absolute;left:50%;top:50%;width:210px;height:210px;margin:-105px 0 0 -105px;display:none;pointer-events:none;z-index:14}',
  '.hud-dmg-arc{position:absolute;left:50%;top:6px;width:60px;height:10px;margin-left:-30px;background:linear-gradient(90deg,rgba(255,60,30,0),rgba(255,80,40,.95),rgba(255,60,30,0));box-shadow:0 0 10px rgba(255,50,20,.75)}',
  '.hud-vignette{position:absolute;inset:0;pointer-events:none;z-index:13;display:block;opacity:0;box-shadow:inset 0 0 140px 34px rgba(190,16,8,.9)}',
  '.hud-flash{position:absolute;inset:0;pointer-events:none;z-index:44;opacity:0;display:block;background:#fff}',
  /* generic screens */
  '.hud-screen{position:absolute;inset:0;display:none;align-items:center;justify-content:center;pointer-events:auto;z-index:60;background:rgba(4,6,9,.74)}',
  '.hud-main{z-index:70;background:rgba(4,6,10,.9)}',
  '.hud-matchend{z-index:72;background:rgba(3,5,8,.93)}',
  '.hud-box{background:rgba(10,14,20,.97);border:3px solid #33404f;box-shadow:0 0 0 2px #05070a,0 0 34px rgba(0,0,0,.85);padding:18px 26px;min-width:360px;max-width:94vw;max-height:88vh;overflow:auto}',
  '.hud-title{font-size:44px;font-weight:bold;letter-spacing:10px;color:#e7efdc;text-align:center;line-height:1.05}',
  '.hud-title2{font-size:19px;letter-spacing:6px;color:#9be08f;text-align:center;margin-top:3px}',
  '.hud-sub{font-size:12px;color:#8f9aa8;text-align:center;margin:10px 0 18px;letter-spacing:1px}',
  '.hud-btn{display:block;padding:8px 14px;margin:6px auto;min-width:280px;text-align:center;font-size:15px;letter-spacing:3px;color:#dfe6ee;background:#17202b;border:2px solid #3b4a5c;cursor:pointer;pointer-events:auto}',
  '.hud-btn:hover,.hud-btn.hud-active{background:#243347;border-color:#d8a24a;color:#fff}',
  '.hud-foot{font-size:11px;color:#5f6b7a;text-align:center;margin-top:14px;letter-spacing:1px;line-height:1.6;white-space:pre-line}',
  '.hud-sec-title{font-size:13px;color:#d8a24a;letter-spacing:2px;margin:12px 0 6px;border-bottom:1px solid #2a3542;padding-bottom:3px}',
  '.hud-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:4px 0}',
  '.hud-row-label{font-size:12px;color:#a8b3c0;letter-spacing:1px}',
  '.hud-seg{display:flex;gap:4px;align-items:center}',
  '.hud-seg-btn{min-width:34px;padding:3px 8px;text-align:center;font-size:12px;background:#17202b;border:2px solid #3b4a5c;cursor:pointer;pointer-events:auto}',
  '.hud-seg-btn.hud-on{background:#2b3b52;border-color:#d8a24a;color:#ffe9a8}',
  '.hud-val{min-width:64px;text-align:center;font-size:14px;color:#ffe9a8;font-weight:bold}',
  '.hud-minus,.hud-plus{width:28px;padding:2px 0;text-align:center;font-size:14px;background:#17202b;border:2px solid #3b4a5c;cursor:pointer;pointer-events:auto;user-select:none}',
  '.hud-minus:hover,.hud-plus:hover{background:#243347;border-color:#d8a24a}',
  '.hud-help-row{font-size:12px;padding:3px 0;color:#b9c4d0;border-bottom:1px dashed #222b36}',
  '.hud-help-key{color:#ffe9a8;font-weight:bold;display:inline-block;min-width:132px}',
  '.hud-help-desc{color:#8f9aa8}',
  /* buy */
  '.hud-buy-box{width:720px;min-width:560px;padding:14px 18px}',
  '.hud-buy-head{display:flex;align-items:baseline;justify-content:space-between;border-bottom:2px solid #2a3542;padding-bottom:6px;margin-bottom:8px}',
  '.hud-buy-title{font-size:18px;letter-spacing:3px;color:#ffe9a8}',
  '.hud-buy-head-right{display:flex;align-items:center;gap:4px}',
  '.hud-buy-meta{font-size:12px;color:#9be08f;letter-spacing:1px}',
  '.hud-buy-meta.hud-buy-off{color:#ff8a6a}',
  '.hud-buy-close{display:inline-block;margin-left:12px;padding:2px 10px;border:2px solid #3b4a5c;background:#17202b;cursor:pointer;pointer-events:auto;font-size:12px;letter-spacing:1px;color:#dfe6ee}',
  '.hud-buy-close:hover{border-color:#d8a24a;color:#fff}',
  '.hud-buy-body{display:flex;gap:14px;align-items:flex-start}',
  '.hud-buy-cats{width:150px;flex:0 0 auto;display:flex;flex-direction:column;gap:3px}',
  '.hud-cat{font-size:13px;padding:5px 8px;border:2px solid #2a3542;background:#131a23;cursor:pointer;color:#b9c4d0;pointer-events:auto;letter-spacing:1px}',
  '.hud-cat.hud-on{border-color:#d8a24a;color:#ffe9a8;background:#232433}',
  '.hud-buy-list{flex:1;display:flex;flex-direction:column;gap:3px;min-height:252px}',
  '.hud-item{display:flex;align-items:center;gap:8px;padding:5px 8px;border:2px solid #2a3542;background:#131a23;cursor:pointer;pointer-events:auto;font-size:13px;color:#dfe6ee}',
  '.hud-item:hover{border-color:#d8a24a;background:#1d2734}',
  '.hud-item-num{color:#8f9aa8;min-width:18px}',
  '.hud-item-name{flex:1;letter-spacing:1px}',
  '.hud-item-price{color:#9be08f;font-weight:bold}',
  '.hud-item.hud-no{opacity:.42;color:#8b94a0}',
  '.hud-item.hud-no .hud-item-price{color:#b06a5a}',
  '.hud-buy-foot{margin-top:8px;font-size:12px;color:#ffe9a8;min-height:16px;letter-spacing:1px}',
  '.hud-buy-hint{font-size:11px;color:#5f6b7a;margin-top:2px;letter-spacing:1px}',
  '.hud-item-empty{font-size:12px;color:#5f6b7a;padding:8px;border:1px dashed #2a3542}',
  /* scoreboard */
  '.hud-score-box{width:780px;min-width:600px}',
  '.hud-score-title{font-size:18px;letter-spacing:3px;color:#ffe9a8;text-align:center;margin-bottom:8px}',
  '.hud-sc-teams{display:flex;gap:12px}',
  '.hud-sc-team{flex:1;background:rgba(8,11,16,.6);border:2px solid #26303c;padding:6px 8px;min-width:0}',
  '.hud-sc-head{display:flex;justify-content:space-between;align-items:baseline;font-size:13px;letter-spacing:2px;padding-bottom:4px;border-bottom:1px solid #2a3542;margin-bottom:4px}',
  '.hud-sc-tname{font-weight:bold}',
  '.hud-sc-tname.hud-t{color:#d8a24a}',
  '.hud-sc-tname.hud-ct{color:#6fa8d8}',
  '.hud-sc-tscore{font-size:16px;color:#fff}',
  '.hud-sc-row{display:flex;align-items:center;font-size:12px;padding:2px 0;border-bottom:1px solid rgba(40,50,62,.5)}',
  '.hud-sc-row.hud-dead{opacity:.42}',
  '.hud-sc-c0{flex:1;min-width:0;overflow:hidden;white-space:nowrap}',
  '.hud-sc-c1,.hud-sc-c2,.hud-sc-c3{width:28px;text-align:right}',
  '.hud-sc-c4{width:58px;text-align:right}',
  '.hud-sc-c5{width:48px;text-align:right;font-size:10px}',
  '.hud-sc-th{color:#5f6b7a;font-size:10px;letter-spacing:1px}',
  '.hud-sc-th .hud-sc-c5{font-size:10px}',
  '.hud-sc-foot{text-align:center;font-size:11px;color:#5f6b7a;margin-top:10px;letter-spacing:1px}',
  '.hud-sc-bomb{color:#ff5a4a;font-weight:bold}',
  /* match end */
  '.hud-me-title{font-size:36px;letter-spacing:8px;text-align:center;color:#ffe9a8;text-shadow:3px 3px 0 #000}',
  '.hud-me-score{font-size:30px;text-align:center;margin:10px 0;letter-spacing:3px}',
  '.hud-me-score .hud-ct{color:#6fa8d8}',
  '.hud-me-score .hud-t{color:#d8a24a}',
  '.hud-me-verdict{font-size:20px;text-align:center;letter-spacing:4px;margin-bottom:8px}',
  '.hud-me-result{font-size:12px;text-align:center;color:#9aa4b2;white-space:pre-line;margin-bottom:12px;letter-spacing:1px}'
].join('\n');

/* =========================================================================
   4. DOM helpers
   ========================================================================= */
function mk(tag, cls, parent, text) {
  var e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = String(text);
  if (parent) parent.appendChild(e);
  return e;
}
function showHide(el, on) {
  if (!el) return;
  el.style.display = on ? (el.__disp || 'block') : 'none';
}
function setDisp(key, el, on, mode) {
  if (!el) return;
  var v = on ? (mode || 'block') : 'none';
  if (cache['d' + key] === v) return;
  cache['d' + key] = v;
  el.style.display = v;
}
function setText(key, el, val) {
  if (!el) return;
  val = String(val);
  if (cache['t' + key] === val) return;
  cache['t' + key] = val;
  el.textContent = val;
}
function setClass(key, el, cls) {
  if (!el) return;
  if (cache['c' + key] === cls) return;
  cache['c' + key] = cls;
  el.className = cls;
}
function setOpacity(key, el, o) {
  if (!el) return;
  o = Math.round(clampNum(o, 0, 1) * 100) / 100;
  if (cache['o' + key] === o) return;
  cache['o' + key] = o;
  el.style.opacity = String(o);
}
function setStyle(key, el, prop, val) {
  if (!el) return;
  val = String(val);
  if (cache['s' + key + prop] === val) return;
  cache['s' + key + prop] = val;
  el.style[prop] = val;
}
function setCssVar(el, name, val) {
  if (!el || !el.style) return;
  try {
    if (typeof el.style.setProperty === 'function') el.style.setProperty(name, val);
    else el.style[name] = val;
  } catch (e) { }
}
function clearChildren(el) {
  if (!el) return;
  var guard = 0;
  while (el.children && el.children.length && guard++ < 4000) {
    try { el.removeChild(el.children[0]); } catch (e) { break; }
  }
}
function removeEl(el) {
  if (!el) return;
  try { if (el.parentNode) el.parentNode.removeChild(el); } catch (e) { }
}
function markClickable(el) {
  if (el) el.__hudClick = true;
  return el;
}
function mkBtn(parent, label, fn, cls) {
  var b = mk('div', 'hud-btn' + (cls ? ' ' + cls : ''), parent, label);
  markClickable(b);
  b.addEventListener('click', function (e) {
    try { if (e && e.stopPropagation) e.stopPropagation(); } catch (er) { }
    try { if (CS.Audio && CS.Audio.play) CS.Audio.play('ui_click', { volume: 0.4 }); } catch (er) { }
    safe(fn, 'btn:' + label);
  });
  return b;
}

/* =========================================================================
   5. build DOM
   ========================================================================= */
function injectStyle() {
  var st = doc.createElement('style');
  st.id = 'hud-css';
  st.textContent = CSS;
  var parent = doc.head || doc.body || doc.documentElement;
  if (parent && parent.appendChild) parent.appendChild(st);
  styleEl = st;
}

function buildAll() {
  buildGameLayer();
  buildMainScreen();
  buildSettingsScreen();
  buildHelpScreen();
  buildBuyScreen();
  buildPauseScreen();
  buildScoreScreen();
  buildMatchEndScreen();
}

function buildGameLayer() {
  var game = els.game = mk('div', 'hud-game', root);

  /* ---- crosshair ---- */
  var cross = els.cross = mk('div', 'hud-cross', game);
  els.crossLines = [];
  var cl = [['hud-cl-t', 'hud-cross-l'], ['hud-cl-b', 'hud-cross-l'], ['hud-cl-l', 'hud-cross-l'], ['hud-cl-r', 'hud-cross-l']];
  for (var i = 0; i < cl.length; i++) els.crossLines.push(mk('i', cl[i][1] + ' ' + cl[i][0], cross));
  mk('i', 'hud-cross-l hud-cl-dot', cross);

  /* ---- top score / clock ---- */
  var top = els.top = mk('div', 'hud-top', game);
  var t = mk('div', 'hud-team hud-team-t', top);
  mk('div', 'hud-team-name', t, 'T');
  els.tScore = mk('div', 'hud-team-score', t, '0');
  els.tDotsWrap = mk('div', 'hud-dots', t);
  els.tDots = [];
  for (var d = 0; d < 5; d++) els.tDots.push(mk('i', 'hud-dot', els.tDotsWrap));
  els.tPipsWrap = mk('div', 'hud-pips', t);
  els.tPips = [];
  for (var p = 0; p < 16; p++) els.tPips.push(mk('i', 'hud-pip', els.tPipsWrap));

  var clock = els.clock = mk('div', 'hud-clock', top);
  els.roundLbl = mk('div', 'hud-round-lbl', clock, 'ROUND 0');
  els.timer = mk('div', 'hud-timer', clock, '0:00');

  var c = mk('div', 'hud-team hud-team-ct', top);
  mk('div', 'hud-team-name', c, 'CT');
  els.ctScore = mk('div', 'hud-team-score', c, '0');
  els.ctDotsWrap = mk('div', 'hud-dots', c);
  els.ctDots = [];
  for (var d2 = 0; d2 < 5; d2++) els.ctDots.push(mk('i', 'hud-dot', els.ctDotsWrap));
  els.ctPipsWrap = mk('div', 'hud-pips', c);
  els.ctPips = [];
  for (var p2 = 0; p2 < 16; p2++) els.ctPips.push(mk('i', 'hud-pip', els.ctPipsWrap));

  /* ---- radar ---- */
  var radar = els.radarWrap = mk('div', 'hud-radar', game);
  var canvas = mk('canvas', '', radar);
  try { canvas.width = 180; canvas.height = 180; } catch (e) { }
  els.radar = canvas;
  radarState.canvas = canvas;
  radarState.ctx = null;
  try { radarState.ctx = canvas.getContext ? canvas.getContext('2d') : null; } catch (e) { radarState.ctx = null; }

  /* ---- vitals ---- */
  var vit = mk('div', 'hud-vitals', game);
  var hpRow = mk('div', 'hud-stat', vit);
  mk('i', 'hud-icon hud-icon-hp', hpRow);
  els.hpVal = mk('div', 'hud-stat-val hud-hp-ok', hpRow, '100');
  mk('div', 'hud-stat-lbl', hpRow, 'HP');
  var arRow = mk('div', 'hud-stat', vit);
  mk('i', 'hud-icon hud-icon-armor', arRow);
  els.armorVal = mk('div', 'hud-stat-val', arRow, '0');
  els.helmet = mk('div', 'hud-helmet', arRow, 'HELMET');
  mk('div', 'hud-stat-lbl', arRow, 'ARMOR');
  var moneyRow = mk('div', 'hud-money-row', vit);
  els.money = mk('div', 'hud-money', moneyRow, '$800');
  els.kd = mk('div', 'hud-kd', moneyRow, 'K 0 D 0');
  els.popups = mk('div', 'hud-popups', game);

  /* ---- ammo ---- */
  var ammo = mk('div', 'hud-ammo', game);
  els.weaponName = mk('div', 'hud-weapon', ammo, '-');
  var ammoRow = mk('div', 'hud-ammo-row', ammo);
  els.ammo = mk('div', 'hud-ammo-mag', ammoRow, '0');
  els.reserve = mk('div', 'hud-ammo-res', ammoRow, '/ 0');
  els.reload = mk('div', 'hud-reload', ammo, 'RELOADING');
  els.reload.style.display = 'none';
  els.grenades = mk('div', 'hud-grenades', ammo, '');

  /* ---- killfeed ---- */
  els.feed = mk('div', 'hud-feed', game);

  /* ---- notices / banners ---- */
  els.announce = mk('div', 'hud-announce', game);
  els.announce.style.display = 'none';
  els.result = mk('div', 'hud-result', game);
  els.result.style.display = 'none';
  els.notify = mk('div', 'hud-notify', game);
  els.notify.style.display = 'none';
  els.hint = mk('div', 'hud-hint', game);
  els.hint.style.display = 'none';
  els.bombWarn = mk('div', 'hud-bombwarn', game, 'BOMB HAS BEEN PLANTED');
  els.bombWarn.style.display = 'none';
  /* bomb countdown lives in its own clear band below the top strip (never over the round timer) */
  els.bombTimer = mk('div', 'hud-bombtimer', game, 'C4 0:40');
  els.bombTimer.style.display = 'none';
  els.progress = mk('div', 'hud-progress', game);
  els.progLabel = mk('div', 'hud-progress-label', els.progress, '');
  var track = mk('div', 'hud-progress-track', els.progress);
  els.progFill = mk('div', 'hud-progress-fill', track);
  els.progress.style.display = 'none';
  els.death = mk('div', 'hud-death', game);
  els.deathTitle = mk('div', 'hud-death-title', els.death, 'YOU WERE KILLED');
  els.deathSub = mk('div', 'hud-death-sub', els.death, 'SPECTATING  观战中  · 等待回合结束');
  els.death.style.display = 'none';
  els.fps = mk('div', 'hud-fps', game, 'FPS 60');
  els.fps.style.display = 'none';

  /* ---- feedback ---- */
  els.hitmarker = mk('div', 'hud-hitmarker', game);
  for (var h = 0; h < 4; h++) mk('i', 'hud-hm-line hud-hm-' + h, els.hitmarker);
  els.hitmarker.style.display = 'none';
  els.dmgPool = [];
  for (var dm = 0; dm < 4; dm++) {
    var dEl = mk('div', 'hud-dmg', game);
    mk('i', 'hud-dmg-arc', dEl);
    dEl.style.display = 'none';
    els.dmgPool.push({ el: dEl, until: 0, angle: 999 });
  }
  els.vignette = mk('div', 'hud-vignette', game);
  els.flash = mk('div', 'hud-flash', root);
  els.flashRed = mk('div', 'hud-flash', root);
  els.flashRed.style.background = '#e01408';
}

/* ---- menu box helper ---- */
function menuScreen(cls) {
  var scr = mk('div', 'hud-screen ' + cls, root);
  scr.style.display = 'none';
  var box = mk('div', 'hud-box', scr);
  return { scr: scr, box: box };
}

function buildMainScreen() {
  var m = menuScreen('hud-main');
  els.main = m.scr;
  var box = m.box;
  box.style.padding = '30px 42px 24px';
  mk('div', 'hud-title', box, 'DE_INFERNO');
  mk('div', 'hud-title2', box, '// PIXEL OPS');
  mk('div', 'hud-sub', box, 'COUNTER-STRIKE · 5 VS 5 · 像素行动');
  mkBtn(box, '开始游戏  START', startMatchFlow, 'hud-main-start');
  mkBtn(box, '操作说明  HELP', function () { openHelp('main'); });
  mkBtn(box, '设置  SETTINGS', function () { openSettings('main'); });
  mk('div', 'hud-foot', box,
    'WASD 移动 · 鼠标瞄准 · 左键开火 · R 换弹 · B 购买 · Tab 记分板 · Esc 暂停\n' +
    '目标：先赢下 16 回合 · 炸弹模式 · de_inferno');
}

function buildSettingsScreen() {
  var m = menuScreen('hud-settings');
  els.settings = m.scr;
  var box = m.box;
  box.style.minWidth = '480px';
  mk('div', 'hud-title2', box, '设置  SETTINGS');
  mk('div', 'hud-sec-title', box, 'AI 难度');

  var diffRow = mk('div', 'hud-row', box);
  mk('div', 'hud-row-label', diffRow, 'DIFFICULTY');
  var diffSeg = mk('div', 'hud-seg', diffRow);
  els.diffBtns = [];
  for (var i = 1; i <= 3; i++) {
    (function (lvl) {
      var b = mk('div', 'hud-seg-btn', diffSeg, String(lvl));
      markClickable(b);
      b.addEventListener('click', function () {
        settings.difficulty = lvl;
        refreshSettings();
        saveSettings();
      });
      els.diffBtns.push(b);
    })(i);
  }

  els.settingsRows = [];

  function stepper(label, key, min, max, step, fmt) {
    var row = mk('div', 'hud-row', box);
    mk('div', 'hud-row-label', row, label);
    var seg = mk('div', 'hud-seg', row);
    var minus = mk('div', 'hud-minus', seg, '-');
    markClickable(minus);
    var val = mk('div', 'hud-val', seg, '');
    var plus = mk('div', 'hud-plus', seg, '+');
    markClickable(plus);
    function apply(delta) {
      var v = Math.round((num(settings[key], 0) + delta * step) * 1000) / 1000;
      v = clampNum(v, min, max, settings[key]);
      settings[key] = v;
      refreshSettings();
      saveSettings();
      if (key === 'pixelScale') applyPixelScale();
      if (key === 'volume') applyVolume();
    }
    minus.addEventListener('click', function () { apply(-1); });
    plus.addEventListener('click', function () { apply(1); });
    els.settingsRows.push(function () { val.textContent = fmt(settings[key]); });
    return row;
  }

  stepper('鼠标灵敏度', 'sensitivity', 0.2, 3.0, 0.1, function (v) { return num(v, 1).toFixed(1); });
  stepper('像素缩放', 'pixelScale', 2, 6, 1, function (v) { return 'x' + Math.round(num(v, 4)); });
  stepper('音量', 'volume', 0, 1, 0.05, function (v) { return Math.round(num(v, 0.6) * 100) + '%'; });

  var fpsRow = mk('div', 'hud-row', box);
  mk('div', 'hud-row-label', fpsRow, '显示 FPS');
  var fpsSeg = mk('div', 'hud-seg', fpsRow);
  els.fpsBtn = mk('div', 'hud-seg-btn', fpsSeg, '开');
  try { els.fpsBtn.style.minWidth = '64px'; } catch (e) { }
  markClickable(els.fpsBtn);
  els.fpsBtn.addEventListener('click', function () {
    settings.showFps = !settings.showFps;
    refreshSettings();
    saveSettings();
  });

  var btnRow = mk('div', 'hud-seg', box);
  btnRow.style.justifyContent = 'center';
  btnRow.style.marginTop = '16px';
  mkBtn(box, '返回  BACK', closeSettings);
}

function buildHelpScreen() {
  var m = menuScreen('hud-help');
  els.help = m.scr;
  var box = m.box;
  box.style.minWidth = '560px';
  mk('div', 'hud-title2', box, '操作说明  CONTROLS');
  var rows = [
    ['WASD', '移动  MOVE'],
    ['Shift', '静步  WALK'],
    ['Ctrl', '蹲 CROUCH'],
    ['Space', '跳 JUMP'],
    ['左键', '开火 FIRE'],
    ['右键', '开镜 / 低抛  AIM / UNDERHAND'],
    ['R', '换弹  RELOAD'],
    ['1 - 3', '主武器 · 手枪 · 刀'],
    ['4 - 8', '手雷  HE / 闪光 / 烟雾 / 燃烧 / 诱饵'],
    ['E', '下包 · 拆包 · 拾取  INTERACT'],
    ['B', '购买菜单  BUY MENU'],
    ['Tab', '记分板（按住） SCOREBOARD'],
    ['Esc', '暂停  PAUSE'],
    ['M', '静音  MUTE'],
    ['G', '丢弃炸弹  DROP BOMB'],
    ['V', '循环像素缩放  PIXEL SCALE']
  ];
  for (var i = 0; i < rows.length; i++) {
    var r = mk('div', 'hud-help-row', box);
    mk('span', 'hud-help-key', r, rows[i][0]);
    mk('span', 'hud-help-desc', r, rows[i][1]);
  }
  mk('div', 'hud-foot', box, '提示：准星扩散表示散布，静止点射最准。');
  mkBtn(box, '返回  BACK', closeHelp);}

function buildBuyScreen() {
  var m = menuScreen('hud-buy');
  els.buy = m.scr;
  var box = m.box;
  box.className = 'hud-box hud-buy-box';
  var head = mk('div', 'hud-buy-head', box);
  mk('div', 'hud-buy-title', head, '购买菜单  //  BUY');
  var headRight = mk('div', 'hud-buy-head-right', head);
  els.buyMeta = mk('span', 'hud-buy-meta', headRight, '$800 · 购买时间');
  var closeB = mk('span', 'hud-buy-close', headRight, '关闭 CLOSE');
  markClickable(closeB);
  closeB.addEventListener('click', function () { closeBuy(); });
  var body = mk('div', 'hud-buy-body', box);
  els.buyCats = mk('div', 'hud-buy-cats', body);
  els.buyList = mk('div', 'hud-buy-list', body);
  els.buyMsg = mk('div', 'hud-buy-foot', box, '');
  mk('div', 'hud-buy-hint', box, '1-9 选择购买 · 点击购买 · 左右方向键 切换分类 · Enter / B / Esc 关闭');
}

function buildPauseScreen() {
  var m = menuScreen('hud-pause');
  els.pause = m.scr;
  var box = m.box;
  mk('div', 'hud-title2', box, '暂停  PAUSED');
  mk('div', 'hud-sub', box, '游戏已暂停');
  mkBtn(box, '继续  RESUME', closePause);
  mkBtn(box, '设置  SETTINGS', function () { openSettings('pause'); });
  mkBtn(box, '操作说明  HELP', function () { openHelp('pause'); });
  mkBtn(box, '重新开始  RESTART', function () { startMatchFlow(); });
  mkBtn(box, '退出到主菜单  MAIN MENU', exitToMain);
}

function buildScoreScreen() {
  var m = menuScreen('hud-score');
  els.score = m.scr;
  var box = m.box;
  box.className = 'hud-box hud-score-box';
  els.scoreTitle = mk('div', 'hud-score-title', box, '记分板  SCOREBOARD');
  els.scoreBody = mk('div', 'hud-sc-teams', box);
  mk('div', 'hud-sc-foot', box, '按住 Tab 关闭记分板');
}

function buildMatchEndScreen() {
  var m = menuScreen('hud-matchend');
  els.matchEnd = m.scr;
  var box = m.box;
  box.style.minWidth = '460px';
  box.style.padding = '26px 36px';
  els.meTitle = mk('div', 'hud-me-title', box, 'MATCH OVER');
  els.meScore = mk('div', 'hud-me-score', box, '0 : 0');
  els.meVerdict = mk('div', 'hud-me-verdict', box, '');
  els.meResult = mk('div', 'hud-me-result', box, '');
  mkBtn(box, '重新比赛  REMATCH', function () { startMatchFlow(); });
  mkBtn(box, '返回主菜单  MAIN MENU', exitToMain);
}

/* =========================================================================
   6. screens & menus
   ========================================================================= */
function screenSet(el, on) {
  if (!el || !el.style) return;
  el.style.display = on ? 'flex' : 'none';
}
function hideScreens() {
  screenSet(els.main, false);
  screenSet(els.settings, false);
  screenSet(els.help, false);
  screenSet(els.buy, false);
  screenSet(els.pause, false);
  screenSet(els.score, false);
  screenSet(els.matchEnd, false);
}
function closeAllMenus() {
  var wasBuyPaused = state.buyPaused;
  state.buyPaused = false;
  state.matchShown = false;      /* a fresh match/resume resets the match-end latch */
  ui.main = ui.settings = ui.help = ui.buy = ui.pause = ui.scoreboard = ui.roundEnd = ui.matchEnd = false;
  hideScreens();
  if (els.game) setDisp('dgame', els.game, state.started, 'block');
  if (wasBuyPaused && CS.Game && CS.Game.state === 'paused') {
    try { CS.Game.resume(); } catch (e) { }
  }
}
function openMain() {
  var wasBuyPaused = state.buyPaused;
  state.buyPaused = false;
  state.matchShown = false;
  ui.main = true; ui.settings = ui.help = ui.buy = ui.pause = ui.scoreboard = ui.roundEnd = ui.matchEnd = false;
  state.started = false;
  hideScreens();
  if (els.main) els.main.style.display = 'flex';
  if (els.game) { els.game.style.display = 'none'; cache.dgame = 'none'; }
  if (wasBuyPaused && CS.Game && CS.Game.state === 'paused') { try { CS.Game.resume(); } catch (e) { } }
}
function openSettings(back) {
  if (ui.main) menuBack = 'main';
  else if (ui.pause) menuBack = 'pause';
  else menuBack = back || 'main';
  ui.settings = true;
  if (els.main) screenSet(els.main, false);
  if (els.pause) screenSet(els.pause, false);
  if (els.settings) screenSet(els.settings, true);
  refreshSettings();
}
function closeSettings() {
  ui.settings = false;
  if (els.settings) screenSet(els.settings, false);
  if (menuBack === 'pause') { ui.pause = true; if (els.pause) screenSet(els.pause, true); }
  else { ui.main = true; if (els.main) screenSet(els.main, true); }
  saveSettings();
}
function openHelp(back) {
  if (ui.main) menuBack = 'main';
  else if (ui.pause) menuBack = 'pause';
  else menuBack = back || 'main';
  ui.help = true;
  if (els.main) screenSet(els.main, false);
  if (els.pause) screenSet(els.pause, false);
  if (els.help) screenSet(els.help, true);
}
function closeHelp() {
  ui.help = false;
  if (els.help) screenSet(els.help, false);
  if (menuBack === 'pause') { ui.pause = true; if (els.pause) screenSet(els.pause, true); }
  else { ui.main = true; if (els.main) screenSet(els.main, true); }
}
function doPause() {
  try { if (CS.Game && CS.Game.state === 'playing' && CS.Game.pause) CS.Game.pause(); } catch (e) { }
}
function openPause() {
  if (!state.started || ui.main || ui.matchEnd) return;
  if (ui.settings || ui.help) {
    ui.settings = false; ui.help = false;
    if (els.settings) screenSet(els.settings, false);
    if (els.help) screenSet(els.help, false);
  }
  if (ui.buy) closeBuy();
  if (els.score) screenSet(els.score, false);
  ui.scoreboard = false;
  ui.pause = true;
  if (els.pause) screenSet(els.pause, true);
  if (els.main) screenSet(els.main, false);
  doPause();
}
function closePause() {
  ui.pause = false;
  if (els.pause) screenSet(els.pause, false);
  try { if (CS.Game && CS.Game.state === 'paused') CS.Game.resume(); } catch (e) { }
}
function exitToMain() {
  ui.pause = false; ui.buy = false; ui.scoreboard = false;
  state.buyPaused = false;
  hideScreens();
  try {
    if (CS.Game && CS.Game.toMenu) CS.Game.toMenu();
    else if (CS.Game && CS.Game.pause) CS.Game.pause();
  } catch (e) { }
  openMain();
}
function openScore() {
  if (!state.started || ui.main || ui.matchEnd) return;
  if (ui.settings || ui.help) return;
  ui.scoreboard = true;
  if (els.score) screenSet(els.score, true);
  refreshScore(true);
}
function closeScore() {
  ui.scoreboard = false;
  if (els.score) screenSet(els.score, false);
  try {
    if (CS.Game && CS.Game.state === 'paused' && !ui.pause && !ui.buy && !ui.main && !ui.matchEnd && !ui.help && !ui.settings) openPause();
  } catch (e) { }
}

/* ---- settings ---- */
function loadSettings() {
  var raw = null;
  try {
    var ls = win.localStorage;
    if (ls && ls.getItem) raw = ls.getItem(SETTINGS_KEY);
  } catch (e) { raw = null; }
  if (!raw) return;
  try {
    var o = JSON.parse(raw);
    if (!o || typeof o !== 'object') return;
    if (typeof o.sensitivity === 'number') settings.sensitivity = clampNum(o.sensitivity, 0.2, 3.0, settings.sensitivity);
    if (typeof o.pixelScale === 'number') settings.pixelScale = Math.round(clampNum(o.pixelScale, 2, 6, settings.pixelScale));
    if (typeof o.volume === 'number') settings.volume = clampNum(o.volume, 0, 1, settings.volume);
    if (typeof o.difficulty === 'number') settings.difficulty = Math.round(clampNum(o.difficulty, 1, 3, settings.difficulty));
    if (typeof o.showFps === 'boolean') settings.showFps = o.showFps;
  } catch (e) { }
}
function saveSettings() {
  try {
    var ls = win.localStorage;
    if (!ls || !ls.setItem) return;
    ls.setItem(SETTINGS_KEY, JSON.stringify({
      sensitivity: settings.sensitivity,
      pixelScale: settings.pixelScale,
      volume: settings.volume,
      difficulty: settings.difficulty,
      showFps: settings.showFps
    }));
  } catch (e) { }
}
function applyPixelScale() {
  try {
    if (CS.Engine && CS.Engine.setPixelScale) {
      CS.Engine.setPixelScale(settings.pixelScale);
      state.pendingPixel = false;
    }
  } catch (e) { }
}
function applyVolume() {
  try { if (CS.Audio && CS.Audio.setVolume) CS.Audio.setVolume(settings.volume); } catch (e) { }
}
function applyInitialSettings() {
  applyVolume();
  if (CS.Engine) applyPixelScale();
  else state.pendingPixel = true;
}
function refreshSettings() {
  if (!els.diffBtns) return;
  for (var i = 0; i < els.diffBtns.length; i++) {
    setClass('diff' + i, els.diffBtns[i], 'hud-seg-btn' + ((i + 1) === Math.round(settings.difficulty) ? ' hud-on' : ''));
  }
  if (els.settingsRows) for (var r = 0; r < els.settingsRows.length; r++) safe(els.settingsRows[r], 'setrow');
  if (els.fpsBtn) setClass('fpsbtn', els.fpsBtn, 'hud-seg-btn' + (settings.showFps ? ' hud-on' : ''));
}

/* ---- start / rematch flow ---- */
function startMatchFlow() {
  try { if (CS.Audio && CS.Audio.init) CS.Audio.init(); } catch (e) { }
  saveSettings();
  applyPixelScale();
  applyVolume();
  closeAllMenus();
  state.started = true;
  state.matchShown = false;
  state.lastMoney = -1;
  state.lastHealth = -1;
  state.prevPhase = '';
  state.prevBomb = false;
  state.lastKiller = '';
  clearKillfeed();
  if (els.game) els.game.style.display = 'block';
  cache.dgame = 'block';
  try {
    if (CS.Game && CS.Game.startMatch) CS.Game.startMatch({ difficulty: settings.difficulty });
  } catch (e) { console.error('[hud] startMatch failed', e); }
  try { if (CS.Game && CS.Game.requestLock) CS.Game.requestLock(); } catch (e) { }
}

/* =========================================================================
   7. buy menu
   ========================================================================= */
var BUY_FALLBACK = {
  glock: { name: 'Glock-18', price: 200 }, usp: { name: 'USP-S', price: 200 },
  p250: { name: 'P250', price: 300 }, deagle: { name: 'Desert Eagle', price: 700 },
  mp9: { name: 'MP9', price: 1250 }, mac10: { name: 'MAC-10', price: 1050 },
  ak47: { name: 'AK-47', price: 2700 }, m4a4: { name: 'M4A4', price: 3100 },
  nova: { name: 'Nova', price: 1050 }, awp: { name: 'AWP', price: 4750 }
};
var PISTOLS = ['glock', 'usp', 'usp_s', 'p250', 'deagle', 'five-seven', 'tec9', 'revolver', 'cz75'];
var SMGS = ['mp9', 'mac10', 'mp7', 'ump', 'p90', 'bizon'];
var SHOTGUNS = ['nova', 'xm1014', 'mag7', 'sawedoff'];
var RIFLES = ['ak47', 'm4a4', 'm4a1', 'awp', 'ssg08', 'aug', 'sg553', 'galil', 'famas', 'scar', 'g3sg1'];
var GEAR_ITEMS = [
  { id: 'armor', name: 'Kevlar 防弹衣', price: 650 },
  { id: 'armor_helmet', name: 'Kevlar + 头盔', price: 1000 },
  { id: 'kit', name: '拆弹器 Defuse Kit', price: 400 }
];
var NADE_NAMES = { he: '高爆手雷 HE', flash: '闪光弹 Flash', smoke: '烟雾弹 Smoke', molly: '燃烧瓶 Molly', decoy: '诱饵弹 Decoy' };
var NADE_ORDER = ['he', 'flash', 'smoke', 'molly', 'decoy'];
var buyState = { cats: [], cat: 0, sig: '', msg: '', msgUntil: 0, msgOk: true };

function weaponEntry(id) {
  var W = CS.Weapons || {}, defs = W.DEFS || {}, def = defs[id];
  var fb = BUY_FALLBACK[id] || {};
  return {
    id: id,
    name: (def && def.name) || fb.name || id,
    price: def && typeof def.price === 'number' ? def.price : (fb.price || 0)
  };
}
function buildBuyCats() {
  var W = CS.Weapons || {}, defs = W.DEFS || {}, order = W.DEF_ORDER || [];
  var cats = [
    { id: 'pistol', name: '手枪', items: [] },
    { id: 'smg', name: '冲锋枪', items: [] },
    { id: 'rifle', name: '步枪', items: [] },
    { id: 'shotgun', name: '霰弹枪', items: [] },
    { id: 'gear', name: '装备', items: [] },
    { id: 'nade', name: '投掷物', items: [] }
  ];
  var seen = {};
  for (var i = 0; i < order.length; i++) {
    var id = order[i];
    if (!id || seen[id]) continue;
    seen[id] = 1;
    var def = defs[id];
    if (def && def.slot === 'knife') continue;
    if (def && def.price === 0) continue;
    var cat = null;
    if (PISTOLS.indexOf(id) >= 0) cat = 0;
    else if (SMGS.indexOf(id) >= 0) cat = 1;
    else if (SHOTGUNS.indexOf(id) >= 0) cat = 3;
    else if (RIFLES.indexOf(id) >= 0) cat = 2;
    else if (def && def.slot === 'primary') cat = 2;
    else if (def && def.slot === 'secondary') cat = 0;
    if (cat === null) continue;
    cats[cat].items.push(weaponEntry(id));
  }
  // fallbacks so the menu is never empty
  if (!cats[0].items.length) cats[0].items.push(weaponEntry('glock'));
  if (!cats[2].items.length) cats[2].items.push(weaponEntry('ak47'));
  cats[4].items = GEAR_ITEMS.slice();
  var prices = (CS.Nades && CS.Nades.PRICES) || { he: 300, flash: 200, smoke: 300, molly: 400, decoy: 50 };
  for (var n = 0; n < NADE_ORDER.length; n++) {
    var t = NADE_ORDER[n];
    if (prices[t] === undefined) continue;
    cats[5].items.push({ id: t, name: NADE_NAMES[t] || t, price: prices[t] });
  }
  buyState.cats = cats;
  buyState.sig = Object.keys(defs).length + ':' + order.length + ':' + Object.keys(prices).length;
}
function buyCatCount() { return buyState.cats.length; }
function rebuildBuyCatsDom() {
  if (!els.buyCats) return;
  clearChildren(els.buyCats);
  for (var i = 0; i < buyState.cats.length; i++) {
    (function (idx) {
      var cat = buyState.cats[idx];
      var row = mk('div', 'hud-cat' + (idx === buyState.cat ? ' hud-on' : ''), els.buyCats, (idx + 1) + '  ' + cat.name);
      markClickable(row);
      row.addEventListener('click', function () { switchCatTo(idx); });
    })(i);
  }
}
function switchCatTo(idx) {
  if (idx < 0) idx = buyState.cats.length - 1;
  if (idx >= buyState.cats.length) idx = 0;
  buyState.cat = idx;
  rebuildBuyCatsDom();
  refreshBuy(true);
}
function switchCat(dir) { switchCatTo(buyState.cat + dir); }
function buyTimeInfo() {
  var G = CS.Game, p = G && G.player, r = G && G.round;
  var canBuy = false;
  try { canBuy = !!(G && G.canBuy && G.canBuy(p)); } catch (e) { }
  var remain = 0;
  if (r) {
    if (r.phase === 'freeze') remain = Math.max(0, num(r.timer, 0));
    else remain = Math.max(0, num(r.timer, 0) - 95);
  }
  return { canBuy: canBuy, remain: remain, phase: r ? r.phase : '' };
}
function refreshBuy(force) {
  if (!ui.buy || !els.buyList) return;
  var G = CS.Game, p = G && G.player;
  if (!p) return;
  var wSig = '';
  try {
    var defs = (CS.Weapons && CS.Weapons.DEFS) || {};
    var order = (CS.Weapons && CS.Weapons.DEF_ORDER) || [];
    var np = (CS.Nades && CS.Nades.PRICES) || { he: 1, flash: 1, smoke: 1, molly: 1, decoy: 1 };
    wSig = Object.keys(defs).length + ':' + order.length + ':' + Object.keys(np).length;
  } catch (e) { }
  if (!buyState.cats.length || buyState.sig !== wSig) buildBuyCats();
  var money = num(p.money, 0);
  var bt = buyTimeInfo();
  var sig = buyState.cat + '|' + money + '|' + (bt.canBuy ? 1 : 0) + '|' + buyState.sig;
  if (force || sig !== buyState.lastSig) {
    buyState.lastSig = sig;
    if (force) rebuildBuyCatsDom();
    var cat = buyState.cats[buyState.cat] || { items: [] };
    clearChildren(els.buyList);
    if (!cat.items.length) {
      mk('div', 'hud-item-empty', els.buyList, '该分类暂无可用物品');
    }
    for (var i = 0; i < cat.items.length && i < 9; i++) {
      (function (item, idx) {
        var afford = money >= item.price;
        var row = mk('div', 'hud-item' + (afford ? '' : ' hud-no'), els.buyList);
        mk('span', 'hud-item-num', row, (idx + 1) + '.');
        mk('span', 'hud-item-name', row, item.name);
        mk('span', 'hud-item-price', row, '$' + item.price);
        markClickable(row);
        row.addEventListener('click', function () { buyItem(item); });
      })(cat.items[i], i);
    }
    // meta
    var timeTxt;
    if (bt.phase === 'freeze') timeTxt = '购买时间 ' + fmtTime(bt.remain);
    else if (bt.canBuy) timeTxt = '可购买 · 剩余 ' + Math.max(0, Math.ceil(bt.remain)) + 's';
    else timeTxt = '购买已结束 — 不能购买';
    setText('buymeta', els.buyMeta, '$' + money + '  ·  ' + timeTxt);
    setClass('buymetac', els.buyMeta, 'hud-buy-meta' + (bt.canBuy ? '' : ' hud-buy-off'));
  }
  // message
  if (buyState.msgUntil > realNow()) {
    setText('buymsg', els.buyMsg, buyState.msg);
    setStyle('buymsgc', els.buyMsg, 'color', buyState.msgOk ? '#9be08f' : '#ff8a6a');
  } else if (cache.tbuymsg !== '') {
    setText('buymsg', els.buyMsg, '');
    cache.tbuymsg = '';
  }
}
function buyItem(item) {
  if (!item) return;
  var G = CS.Game, p = G && G.player;
  if (!p) return;
  var res = null;
  try {
    if (G.buy) res = G.buy(p, item.id);
    else res = { ok: false, msg: '无法购买' };
  } catch (e) { res = { ok: false, msg: '购买出错' }; }
  var ok = res === true || (res && res.ok);
  var msg = (res && res.msg) ? res.msg : (ok ? '已购买' + item.name : '无法购买 ' + item.name);
  buyState.msg = msg;
  buyState.msgOk = !!ok;
  buyState.msgUntil = realNow() + 2.6;
  cache.tbuymsg = '__';
  setText('buymsg', els.buyMsg, msg);
  setStyle('buymsgc', els.buyMsg, 'color', ok ? '#9be08f' : '#ff8a6a');
  refreshBuy(true);
}
function buyIndex(i) {
  if (!ui.buy) return;
  var cat = buyState.cats[buyState.cat];
  if (!cat || !cat.items[i]) return;
  buyItem(cat.items[i]);
}
function applyDevBuyCat() {
  if (!DEV.buyCat) return;
  var want = DEV.buyCat;
  for (var i = 0; i < buyState.cats.length; i++) {
    var c = buyState.cats[i];
    if (!c) continue;
    if (String(c.id).toLowerCase() === want || String(c.name).toLowerCase().indexOf(want) >= 0) {
      buyState.cat = i;
      return;
    }
  }
}
function openBuy() {
  if (!state.started || ui.main || ui.matchEnd) return;
  if (ui.buy) { closeBuy(); return; }
  if (ui.settings || ui.help) return;
  state.buyPaused = false;
  try {
    if (CS.Game && CS.Game.state === 'playing' && CS.Game.pause) {
      state.buyPaused = true;
      CS.Game.pause();
    } else if (CS.Game && CS.Game.state === 'paused') {
      state.buyPaused = true;
    }
  } catch (e) { }
  // game.pause() may have opened the pause screen via setMenu('pause'): close it again
  if (ui.pause) { ui.pause = false; if (els.pause) screenSet(els.pause, false); }
  ui.buy = true;
  if (els.buy) screenSet(els.buy, true);
  if (els.main) screenSet(els.main, false);
  buildBuyCats();
  applyDevBuyCat();
  rebuildBuyCatsDom();
  buyState.msg = '';
  buyState.msgUntil = 0;
  if (els.buyMsg) { els.buyMsg.textContent = ''; cache.tbuymsg = ''; }
  buyState.lastSig = '';
  refreshBuy(true);
}
function closeBuy() {
  ui.buy = false;
  if (els.buy) screenSet(els.buy, false);
  var wasPaused = state.buyPaused;
  state.buyPaused = false;
  if (wasPaused) {
    try { if (CS.Game && CS.Game.state === 'paused') CS.Game.resume(); } catch (e) { }
  }
}

/* =========================================================================
   8. scoreboard
   ========================================================================= */
function scoreSig() {
  var G = CS.Game;
  if (!G || !G.round) return '';
  var s = G.round.num + ':' + G.round.scoreT + ':' + G.round.scoreCT + ':';
  for (var i = 0; i < G.actors.length; i++) {
    var a = G.actors[i];
    s += a.name + a.kills + '/' + a.deaths + '/' + a.assists + '/' + a.money + '/' + (a.alive ? 1 : 0) + '/' + (a.hasBomb ? 1 : 0) + ';';
  }
  return s;
}
function refreshScore(force) {
  if (!ui.scoreboard || !els.scoreBody) return;
  var G = CS.Game;
  if (!G || !G.round || !G.actors) {
    clearChildren(els.scoreBody);
    return;
  }
  var sig = scoreSig();
  if (!force && cache.scoreSig === sig) return;
  cache.scoreSig = sig;
  var r = G.round;
  setText('sctitle', els.scoreTitle, '记分板  SCOREBOARD   ·   第' + Math.max(1, num(r.num, 1)) + ' 回合');
  clearChildren(els.scoreBody);
  addScoreTeam('TERRORISTS', 'T', COLOR_T, r.scoreT, G.actors.filter(function (a) { return a.team === 'T'; }));
  addScoreTeam('COUNTER-TERRORISTS', 'CT', COLOR_CT, r.scoreCT, G.actors.filter(function (a) { return a.team === 'CT'; }));
}
function addScoreTeam(title, team, color, score, actors) {
  var sec = mk('div', 'hud-sc-team', els.scoreBody);
  var head = mk('div', 'hud-sc-head', sec);
  var nm = mk('span', 'hud-sc-tname hud-' + teamClass(team), head, title);
  nm.style.color = color;
  mk('span', 'hud-sc-tscore', head, String(num(score, 0)));
  var rows = actors.slice().sort(function (a, b) { return (b.kills - a.kills) || (a.deaths - b.deaths); });
  var header = mk('div', 'hud-sc-row hud-sc-th', sec);
  mk('span', 'hud-sc-c0', header, '玩家');
  mk('span', 'hud-sc-c1', header, 'K');
  mk('span', 'hud-sc-c2', header, 'D');
  mk('span', 'hud-sc-c3', header, 'A');
  mk('span', 'hud-sc-c4', header, '资金');
  mk('span', 'hud-sc-c5', header, '状态');
  for (var i = 0; i < rows.length; i++) {
    var a = rows[i];
    var row = mk('div', 'hud-sc-row' + (a.alive ? '' : ' hud-dead'), sec);
    var nameCell = mk('span', 'hud-sc-c0', row, (a.isBot ? '' : '★') + a.name + (a.hasBomb ? ' [C4]' : ''));
    nameCell.style.color = color;
    mk('span', 'hud-sc-c1', row, String(num(a.kills, 0)));
    mk('span', 'hud-sc-c2', row, String(num(a.deaths, 0)));
    mk('span', 'hud-sc-c3', row, String(num(a.assists, 0)));
    mk('span', 'hud-sc-c4', row, '$' + num(a.money, 0));
    mk('span', 'hud-sc-c5', row, a.alive ? '存活' : '阵亡');
  }
}

/* =========================================================================
   9. match end
   ========================================================================= */
function fillMatchEnd() {
  var G = CS.Game;
  if (!G || !G.round) return;
  var r = G.round;
  var sCT = num(r.scoreCT, 0), sT = num(r.scoreT, 0);
  setText('mescore', els.meScore, 'CT ' + sCT + '  — ' + sT + ' T');
  var playerTeam = (G.player && G.player.team) || 'CT';
  /* prefer the real round winner; when there is none (debug/preview / tie) hide the verdict */
  var winner = r.winner ? String(r.winner).toUpperCase() : '';
  var playerWin = null;
  if (winner) {
    var isCT = winner.indexOf('CT') >= 0 || winner.indexOf('COUNTER') >= 0;
    var isT = !isCT && (winner === 'T' || winner.indexOf('TERROR') >= 0);
    if (isCT || isT) playerWin = (isCT && playerTeam === 'CT') || (isT && playerTeam === 'T');
  } else if (sCT !== sT) {
    playerWin = playerTeam === 'CT' ? sCT > sT : sT > sCT;
  }
  if (playerWin === null) {
    setText('meverdict', els.meVerdict, '');
    setDisp('meverdict', els.meVerdict, false);
  } else {
    setDisp('meverdict', els.meVerdict, true, 'block');
    setText('meverdict', els.meVerdict, playerWin ? 'VICTORY  胜利' : 'DEFEAT  失败');
    if (els.meVerdict) els.meVerdict.style.color = playerWin ? COLOR_HP : COLOR_RED;
  }
  setText('meresult', els.meResult, state.lastRoundResult || '');
}
function openMatchEnd() {
  ui.matchEnd = true;
  ui.main = false; ui.buy = false; ui.pause = false; ui.settings = false; ui.help = false; ui.scoreboard = false;
  hideScreens();
  if (els.matchEnd) screenSet(els.matchEnd, true);
  fillMatchEnd();
  state.matchShown = true;
}

/* =========================================================================
   10. notification / banner API helpers
   ========================================================================= */
function showResult(text) {
  var now = realNow();
  if (!text) { text = ''; }
  state.lastRoundResult = text;
  state.resultUntil = now + 4.6;
  setText('result', els.result, text);
  if (els.result) {
    els.result.style.color = /恐怖|Terror/i.test(text) ? COLOR_T : (/反恐|Counter|CT/i.test(text) ? COLOR_CT : '#dbe6f5');
  }
  setDisp('result', els.result, !!text);
  if (ui.matchEnd) fillMatchEnd();
}
function hideResult() {
  state.resultUntil = 0;
  setDisp('result', els.result, false);
}
function announce(text, dur) {
  if (!els.announce) return;
  state.announceUntil = realNow() + (dur || 2.4);
  setText('announce', els.announce, text || '');
  setDisp('announce', els.announce, !!text);
}
function announceRound(n) {
  announce('ROUND ' + Math.max(1, n) + ' — CT vs T', 2.4);
  state.prevNum = n;
}
function clearKillfeed() {
  feedItems.length = 0;
  if (els.feed) clearChildren(els.feed);
}
function addMoneyPopup(text, bad) {
  if (!els.popups) return;
  var el = mk('div', 'hud-pop' + (bad ? ' hud-pop-bad' : ''), els.popups, text);
  popups.push({ el: el, until: realNow() + 1.25 });
  while (popups.length > 5) {
    var old = popups.shift();
    if (old && old.el) removeEl(old.el);
  }
}

/* =========================================================================
   11. radar (2D canvas, cached static layer, 20 Hz)
   ========================================================================= */
var radarState = {
  canvas: null, ctx: null, staticCanvas: null, staticBounds: null, staticKey: '',
  acc: 0, scale: 4, lastDraw: 0
};
var feedItems = [];
var popups = [];

function computeBounds(solids) {
  var minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (var i = 0; i < solids.length; i++) {
    var s = solids[i];
    var hw = num(s.w, 1) / 2, hd = num(s.d, 1) / 2;
    minX = Math.min(minX, num(s.x, 0) - hw); maxX = Math.max(maxX, num(s.x, 0) + hw);
    minZ = Math.min(minZ, num(s.z, 0) - hd); maxZ = Math.max(maxZ, num(s.z, 0) + hd);
  }
  if (minX > maxX) return { minX: -32, maxX: 32, minZ: -32, maxZ: 32 };
  return { minX: minX, maxX: maxX, minZ: minZ, maxZ: maxZ };
}
function buildRadarStatic() {
  var MAP = CS.MAP;
  if (!MAP || !MAP.solids || !MAP.solids.length) return;
  var key = MAP.solids.length + ':' + (MAP.name || '') + ':' + JSON.stringify(MAP.bounds || null);
  if (radarState.staticCanvas && radarState.staticKey === key) return;
  var b = MAP.bounds && MAP.bounds.min ? { minX: MAP.bounds.min.x, maxX: MAP.bounds.max.x, minZ: MAP.bounds.min.z, maxZ: MAP.bounds.max.z } : computeBounds(MAP.solids);
  var pad = 2;                    /* world meters of padding around the map */
  var ppm = 4;                    /* static pixels per meter (radar scale is 4 -> 1:1 crisp) */
  var w = Math.max(8, Math.ceil((b.maxX - b.minX + pad * 2) * ppm));
  var h = Math.max(8, Math.ceil((b.maxZ - b.minZ + pad * 2) * ppm));
  if (w > 2048) { ppm = ppm * 2048 / w; w = 2048; h = Math.ceil(h * ppm / 4); }
  var staticBounds = { minX: b.minX - pad, maxX: b.maxX + pad, minZ: b.minZ - pad, maxZ: b.maxZ + pad };
  var cv = doc.createElement('canvas');
  try { cv.width = w; cv.height = h; } catch (e) { return; }
  var c2 = null;
  try { c2 = cv.getContext ? cv.getContext('2d') : null; } catch (e) { c2 = null; }
  if (!c2) { radarState.staticCanvas = cv; radarState.staticBounds = staticBounds; radarState.staticKey = key; return; }
  c2.fillStyle = '#0c1219';
  c2.fillRect(0, 0, w, h);
  var list = MAP.solids.slice().sort(function (a, b2) {
    return (num(b2.w, 1) * num(b2.d, 1)) - (num(a.w, 1) * num(a.d, 1));
  });
  for (var i = 0; i < list.length; i++) {
    var s = list[i];
    if (s.hideOnRadar) continue;
    var x = (num(s.x, 0) - num(s.w, 1) / 2 - b.minX + pad) * ppm;
    var z = (num(s.z, 0) - num(s.d, 1) / 2 - b.minZ + pad) * ppm;
    var sw = Math.max(1, Math.round(num(s.w, 1) * ppm));
    var sd = Math.max(1, Math.round(num(s.d, 1) * ppm));
    var col = null;
    try { col = CS.hexToRGB(s.color === undefined ? 0x6f6455 : s.color); } catch (e) { col = [0.45, 0.42, 0.36]; }
    var heightF = clampNum(num(s.h, 1) * 0.07, 0.05, 0.5);
    var r = Math.round(clampNum(col[0] * 0.42 + heightF, 0, 1) * 255);
    var g = Math.round(clampNum(col[1] * 0.44 + heightF, 0, 1) * 255);
    var bl = Math.round(clampNum(col[2] * 0.52 + heightF * 1.15, 0, 1) * 255);
    c2.fillStyle = 'rgb(' + r + ',' + g + ',' + bl + ')';
    c2.fillRect(Math.round(x), Math.round(z), sw, sd);
  }
  /* world-aligned grid every 8m (rotates with the radar, keeps empty space readable) */
  c2.strokeStyle = 'rgba(150,190,230,0.10)';
  c2.lineWidth = 1;
  var gx0 = Math.ceil(b.minX / 8) * 8;
  for (var gx = gx0; gx <= b.maxX; gx += 8) {
    var px = Math.round((gx - b.minX + pad) * ppm) + 0.5;
    c2.beginPath(); c2.moveTo(px, 0); c2.lineTo(px, h); c2.stroke();
  }
  var gz0 = Math.ceil(b.minZ / 8) * 8;
  for (var gz = gz0; gz <= b.maxZ; gz += 8) {
    var pz = Math.round((gz - b.minZ + pad) * ppm) + 0.5;
    c2.beginPath(); c2.moveTo(0, pz); c2.lineTo(w, pz); c2.stroke();
  }
  radarState.staticCanvas = cv;
  radarState.staticBounds = staticBounds;
  radarState.staticKey = key;
}
function bombPosition() {
  var G = CS.Game;
  if (!G) return null;
  var r = G.round || {};
  if (!r.bombPlanted) return null;
  var cand = null;
  try {
    if (G.bombInfo) {
      var bi = G.bombInfo();
      if (bi) cand = bi.pos || bi.position || (bi.bomb && bi.bomb.pos) || null;
    }
  } catch (e) { cand = null; }
  if (!cand && G.bomb && G.bomb.pos) cand = G.bomb.pos;
  if (!cand && r.bombPos) cand = r.bombPos;
  if (!cand && r.bombSite && CS.MAP && CS.MAP.sites && CS.MAP.sites[r.bombSite]) cand = CS.MAP.sites[r.bombSite].center;
  return cand && typeof cand.x === 'number' ? cand : null;
}
function droppedBombPosition() {
  try {
    var G = CS.Game;
    if (G && G.bombInfo) {
      var bi = G.bombInfo();
      if (bi && bi.dropped && bi.dropped.pos) return bi.dropped.pos;
    }
    if (G && G.bomb && G.bomb.dropped && G.bomb.dropped.pos) return G.bomb.dropped.pos;
  } catch (e) { }
  return null;
}
function actorVisibleFromPlayer(p, a) {
  if (!p || !a) return false;
  var dx = num(a.pos.x) - num(p.pos.x), dz = num(a.pos.z) - num(p.pos.z);
  if (Math.sqrt(dx * dx + dz * dz) > 80) return false;
  if (!CS.Collide || !CS.Collide.segmentClear) return true;
  var e1 = { x: p.pos.x, y: p.pos.y + num(p.eyeHeight, 1.6), z: p.pos.z };
  var e2 = { x: a.pos.x, y: a.pos.y + num(a.eyeHeight, 1.6), z: a.pos.z };
  try { if (!CS.Collide.segmentClear(e1, e2)) return false; } catch (e) { }
  try { if (CS.Nades && CS.Nades.sightBlocked && CS.Nades.sightBlocked(e1, e2)) return false; } catch (e) { }
  return true;
}
function drawRadar(now) {
  var ctx = radarState.ctx;
  if (!ctx) return;
  var G = CS.Game;
  var p = G && G.player;
  var MAP = CS.MAP;
  if (!p || !p.pos || !MAP) return;
  buildRadarStatic();
  var S = 180, cx = S / 2, cy = S / 2, scale = radarState.scale;
  var yaw = num(p.yaw, 0);
  var cosY = Math.cos(yaw), sinY = Math.sin(yaw);
  var px = num(p.pos.x, 0), pz = num(p.pos.z, 0);

  ctx.clearRect(0, 0, S, S);
  ctx.fillStyle = '#0c1219';
  ctx.fillRect(0, 0, S, S);
  /* background range ring so out-of-map space still reads as a radar */
  ctx.strokeStyle = 'rgba(120,160,200,0.09)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(cx, cy, 54, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, 88, 0, Math.PI * 2); ctx.stroke();
  if (ctx.imageSmoothingEnabled !== undefined) ctx.imageSmoothingEnabled = false;

  function w2r(x, z) {
    var rx = x - px, rz = z - pz;
    return { x: cx + (rx * cosY - rz * sinY) * scale, y: cy + (-rx * sinY - rz * cosY) * scale };
  }

  // static layer (clipped)
  if (radarState.staticCanvas && radarState.staticBounds) {
    var sb = radarState.staticBounds;
    ctx.save();
    ctx.beginPath();
    ctx.rect(2, 2, S - 4, S - 4);
    ctx.clip();
    ctx.translate(cx, cy);
    ctx.transform(cosY * scale, -sinY * scale, -sinY * scale, -cosY * scale,
      (-px * cosY + pz * sinY) * scale, (px * sinY + pz * cosY) * scale);
    try { ctx.drawImage(radarState.staticCanvas, sb.minX, sb.minZ, sb.maxX - sb.minX, sb.maxZ - sb.minZ); } catch (e) { }
    ctx.restore();
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(2, 2, S - 4, S - 4);
  ctx.clip();

  // view cone
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, 42, -Math.PI / 2 - 0.55, -Math.PI / 2 + 0.55);
  ctx.closePath();
  ctx.fillStyle = 'rgba(170,220,255,0.14)';
  ctx.fill();
  ctx.restore();

  // sites (upright letters)
  var sites = MAP.sites || {};
  for (var sk in sites) {
    var st = sites[sk];
    if (!st || !st.center) continue;
    var sp = w2r(num(st.center.x, 0), num(st.center.z, 0));
    if (sp.x < -10 || sp.x > S + 10 || sp.y < -10 || sp.y > S + 10) continue;
    if (st.plantRadius) {
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, num(st.plantRadius, 4.5) * scale, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(216,162,74,0.30)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.font = 'bold 10px Consolas,monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.9)';
    ctx.fillText(String(st.label || sk), sp.x + 1, sp.y + 1);
    ctx.fillStyle = '#e8c27a';
    ctx.fillText(String(st.label || sk), sp.x, sp.y);
  }

  var blink = 0.45 + 0.55 * Math.abs(Math.sin(now * 5.5));

  // agents
  var actors = G.actors || [];
  for (var i = 0; i < actors.length; i++) {
    var a = actors[i];
    if (!a || !a.alive || a === p) continue;
    if (!a.pos) continue;
    var sameTeam = a.team === p.team;
    if (!sameTeam && !actorVisibleFromPlayer(p, a)) continue;
    var q = w2r(num(a.pos.x, 0), num(a.pos.z, 0));
    if (q.x < 2 || q.x > S - 2 || q.y < 2 || q.y > S - 2) continue;
    var size = sameTeam ? 4 : 5;
    var col = a.team === 'T' ? COLOR_T : COLOR_CT;
    if (!sameTeam) {
      ctx.fillStyle = 'rgba(0,0,0,0.9)';
      ctx.fillRect(q.x - size / 2 - 1, q.y - size / 2 - 1, size + 2, size + 2);
      ctx.strokeStyle = 'rgba(255,80,60,' + (0.5 + 0.5 * Math.abs(Math.sin(now * 4.5))) + ')';
      ctx.lineWidth = 1;
      ctx.strokeRect(q.x - size / 2 - 2.5, q.y - size / 2 - 2.5, size + 5, size + 5);
    }
    ctx.fillStyle = col;
    ctx.fillRect(q.x - size / 2, q.y - size / 2, size, size);
    if (a.hasBomb && (sameTeam || a.team === 'T')) {
      ctx.fillStyle = 'rgba(255,70,50,' + blink + ')';
      ctx.fillRect(q.x - 4, q.y - 8, 8, 3);
    }
  }

  // dropped bomb
  var dropped = droppedBombPosition();
  if (dropped && !(G.round && G.round.bombPlanted)) {
    var dq = w2r(num(dropped.x, 0), num(dropped.z, 0));
    if (dq.x > 2 && dq.x < S - 2 && dq.y > 2 && dq.y < S - 2) {
      ctx.fillStyle = 'rgba(255,160,60,' + blink + ')';
      ctx.fillRect(dq.x - 3, dq.y - 3, 6, 6);
    }
  }

  // planted bomb
  var bp = bombPosition();
  if (bp) {
    var bq = w2r(num(bp.x, 0), num(bp.z, 0));
    if (bq.x > 2 && bq.x < S - 2 && bq.y > 2 && bq.y < S - 2) {
      ctx.fillStyle = 'rgba(0,0,0,0.85)';
      ctx.fillRect(bq.x - 6, bq.y - 6, 12, 12);
      ctx.fillStyle = 'rgba(255,50,35,' + blink + ')';
      ctx.fillRect(bq.x - 4, bq.y - 4, 8, 8);
      ctx.strokeStyle = 'rgba(255,240,200,' + blink + ')';
      ctx.lineWidth = 1;
      ctx.strokeRect(bq.x - 5, bq.y - 5, 10, 10);
    }
  }

  // player arrow (always points up: radar rotates with yaw)
  ctx.beginPath();
  ctx.moveTo(cx, cy - 8);
  ctx.lineTo(cx - 5, cy + 5);
  ctx.lineTo(cx + 5, cy + 5);
  ctx.closePath();
  ctx.fillStyle = '#e9ffe0';
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.9)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  // radar border accents
  ctx.strokeStyle = '#26303c';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, S - 2, S - 2);
}
function radarTick(dt) {
  radarState.acc += dt;
  if (radarState.acc < 0.05) return;
  radarState.acc = 0;
  safe(function () { drawRadar(realNow()); }, 'radar');
}

/* =========================================================================
   12. per-frame HUD updates
   ========================================================================= */
function updateCrosshair(p) {
  var on = state.started && !ui.main && !ui.matchEnd && !ui.buy && !ui.pause && !ui.settings && !ui.help && p && p.alive;
  setDisp('cross', els.cross, !!on);
  if (!on) return;
  var spread = 0;
  try { if (CS.Weapons && CS.Weapons.spreadOf) spread = num(CS.Weapons.spreadOf(p), 0); } catch (e) { }
  var gap = 5 + clampNum(spread, 0, 1.6) * 32;
  var vx = num(p.vel && p.vel.x, 0), vz = num(p.vel && p.vel.z, 0);
  var spd = Math.sqrt(vx * vx + vz * vz);
  if (spd > 0.4) gap += 3;
  if (spd > 3.2) gap += 4;
  if (p.onGround === false) gap += 9;
  if (p.crouching) gap -= 1;
  gap = Math.round(clampNum(gap, 2, 46) * 2) / 2;
  if (cache.crossGap === gap) return;
  cache.crossGap = gap;
  setCssVar(els.cross, '--gap', gap + 'px');
}

function updateTop(p, r, now) {
  if (!r) return;
  var numRound = Math.max(0, Math.floor(num(r.num, 0)));
  var phaseTxt = r.phase === 'freeze' ? '冻结' : (r.phase === 'end' ? '回合结束' : (r.phase === 'over' ? '比赛结束' : ''));
  setText('roundlbl', els.roundLbl, 'ROUND ' + numRound + (phaseTxt ? ' · ' + phaseTxt : ''));
  setText('timer', els.timer, fmtTime(Math.max(0, num(r.timer, 0))));
  setText('tscore', els.tScore, String(num(r.scoreT, 0)));
  setText('ctscore', els.ctScore, String(num(r.scoreCT, 0)));

  var aliveT = 0, aliveCT = 0, actors = (CS.Game && CS.Game.actors) || [];
  for (var i = 0; i < actors.length; i++) {
    if (!actors[i].alive) continue;
    if (actors[i].team === 'T') aliveT++;
    else if (actors[i].team === 'CT') aliveCT++;
  }
  if (cache.aliveT !== aliveT) {
    cache.aliveT = aliveT;
    for (var dt = 0; dt < 5; dt++) setClass('tdot' + dt, els.tDots[dt], 'hud-dot' + (dt < aliveT ? '' : ' hud-dot-dead'));
  }
  if (cache.aliveCT !== aliveCT) {
    cache.aliveCT = aliveCT;
    for (var dc = 0; dc < 5; dc++) setClass('ctdot' + dc, els.ctDots[dc], 'hud-dot' + (dc < aliveCT ? '' : ' hud-dot-dead'));
  }
  var sT = num(r.scoreT, 0), sCT = num(r.scoreCT, 0);
  if (cache.pipT !== sT) {
    cache.pipT = sT;
    for (var pt = 0; pt < 16; pt++) setClass('tpip' + pt, els.tPips[pt], 'hud-pip' + (pt < sT ? ' hud-pip-on' : ''));
  }
  if (cache.pipCT !== sCT) {
    cache.pipCT = sCT;
    for (var pc = 0; pc < 16; pc++) setClass('cpip' + pc, els.ctPips[pc], 'hud-pip' + (pc < sCT ? ' hud-pip-on' : ''));
  }

  var planted = !!(r.bombPlanted);
  var showBomb = planted && state.started && !ui.main && !ui.roundEnd;
  setDisp('bombtimer', els.bombTimer, showBomb, 'block');
  setDisp('bombwarn', els.bombWarn, showBomb, 'block');
  if (planted) {
    var bt = num(r.bombTimer, 0);
    if (bt <= 0) bt = 0;
    setText('bombtimer', els.bombTimer, 'C4  ' + fmtTime(bt));
    setStyle('bombtimerc', els.bombTimer, 'color', bt < 10 ? '#ff2a1a' : '#ff6a4a');
  }
}

function updateVitals(p, now) {
  var hp = Math.max(0, Math.round(num(p.health, 100)));
  var hpc = hp > 50 ? 'hud-stat-val hud-hp-ok' : (hp > 25 ? 'hud-stat-val hud-hp-mid' : 'hud-stat-val hud-hp-low');
  setText('hp', els.hpVal, String(hp));
  setClass('hpc', els.hpVal, hpc);
  var armor = Math.max(0, Math.round(num(p.armor, 0)));
  setText('armor', els.armorVal, String(armor));
  setDisp('helmet', els.helmet, !!p.helmet, 'block');
  setText('kd', els.kd, 'K ' + num(p.kills, 0) + '  D ' + num(p.deaths, 0) + '  A ' + num(p.assists, 0));

  var money = Math.round(num(p.money, 0));
  setText('money', els.money, '$' + money);
  if (state.lastMoney >= 0 && money !== state.lastMoney) {
    var delta = money - state.lastMoney;
    addMoneyPopup((delta > 0 ? '+$' : '-$') + Math.abs(delta), delta < 0);
    state.moneyFlashUntil = now + 0.45;
    setClass('moneyc', els.money, 'hud-money ' + (delta > 0 ? 'hud-gain' : 'hud-spend'));
  }
  state.lastMoney = money;
  if (state.moneyFlashUntil && now > state.moneyFlashUntil) {
    state.moneyFlashUntil = 0;
    setClass('moneyc', els.money, 'hud-money');
  }
  // damage detection (for optional direction arcs when game exposes a source)
  var nHealth = num(p.health, 100);
  if (state.lastHealth >= 0 && nHealth < state.lastHealth - 0.5) {
    var src = null;
    try {
      if (CS.Game && CS.Game.lastDamage && CS.Game.lastDamage.attacker) src = CS.Game.lastDamage.attacker.pos;
      else if (p.lastAttacker && p.lastAttacker.pos) src = p.lastAttacker.pos;
      else if (p.lastHitBy && p.lastHitBy.pos) src = p.lastHitBy.pos;
    } catch (e) { }
    if (src) addDamageDir(src, p);
  }
  state.lastHealth = nHealth;
}

function updateAmmo(p) {
  var info = null;
  try { info = CS.Weapons && CS.Weapons.hudInfo ? CS.Weapons.hudInfo(p) : null; } catch (e) { info = null; }
  if (!info && p.weapon) {
    info = {
      name: (p.weapon.def && p.weapon.def.name) || p.weapon.id || '-',
      ammo: p.weapon.ammo, reserve: p.weapon.reserve,
      reloading: num(p.weapon.reloading, 0) > 0, progress: 0
    };
  }
  if (!info) info = { name: '-', ammo: 0, reserve: 0, reloading: false, progress: 0 };
  setText('weapon', els.weaponName, info.name || '-');
  setText('ammo', els.ammo, String(num(info.ammo, 0)));
  setText('reserve', els.reserve, '/ ' + num(info.reserve, 0));
  setDisp('reload', els.reload, !!info.reloading, 'block');
  if (info.reloading) setText('reload', els.reload, 'RELOADING ' + Math.round(clampNum(num(info.progress, 0), 0, 1) * 100) + '%');
  setStyle('ammoc', els.ammo, 'color', num(info.ammo, 0) === 0 ? '#ff5a4a' : '#e8e8e8');

  var grenadeTxt = '';
  try {
    if (CS.Nades && CS.Nades.hudInfo) {
      var ni = CS.Nades.hudInfo(p);
      var counts = (ni && ni.counts) || p.grenades || {};
      var labels = { he: 'HE', flash: 'FL', smoke: 'SM', molly: 'MO', decoy: 'DE' };
      var order = ['he', 'flash', 'smoke', 'molly', 'decoy'];
      for (var i = 0; i < order.length; i++) {
        var t = order[i];
        var n = num(counts[t], 0);
        if (n > 0) grenadeTxt += labels[t] + ' ' + n + '  ';
      }
      if (ni && ni.selected) grenadeTxt = '> ' + (labels[ni.selected] || ni.selected) + '  ' + grenadeTxt;
    }
  } catch (e) { }
  setText('nades', els.grenades, grenadeTxt);
}

function updateProgress(p, r, dt, now) {
  var label = '', frac = 0, color = COLOR_T;
  if (r) {
    var pp = num(r.plantProgress, 0), dp = num(r.defuseProgress, 0);
    if (pp > 1) pp = pp / 100;
    if (dp > 1) dp = dp / 100;
    if (pp > 0.001 && pp < 0.999) { label = '正在安放炸弹 PLANTING  ' + Math.round(pp * 100) + '%'; frac = pp; color = COLOR_T; }
    else if (dp > 0.001 && dp < 0.999) { label = '正在拆除炸弹 DEFUSING  ' + Math.round(dp * 100) + '%'; frac = dp; color = COLOR_CT; }
    else if (state.started && p && p.alive && p.intent && p.intent.wantUse) {
      // infer from round phase (no explicit progress available)
      var site = null;
      try { if (CS.Map || CS.Game && CS.Game.actorSite) site = CS.Game.actorSite(p); } catch (e) { }
      var nearBomb = false;
      try { var bp = bombPosition(); if (bp) nearBomb = Math.hypot(bp.x - p.pos.x, bp.z - p.pos.z) < 2.2; } catch (e) { }
      if (p.team === 'T' && p.hasBomb && site && !r.bombPlanted) {
        state.inferUse += dt;
        frac = clampNum(state.inferUse / 3.2, 0, 1);
        label = '正在安放炸弹 PLANTING  ' + Math.round(frac * 100) + '%';
        color = COLOR_T;
      } else if (p.team === 'CT' && r.bombPlanted && nearBomb) {
        state.inferUse += dt;
        var need = p.hasKit ? 5 : 10;
        frac = clampNum(state.inferUse / need, 0, 1);
        label = '正在拆除炸弹 DEFUSING  ' + Math.round(frac * 100) + '%';
        color = COLOR_CT;
      } else state.inferUse = 0;
    } else state.inferUse = 0;
  }
  var show = frac > 0.001;
  setDisp('progress', els.progress, show, 'block');
  if (show) {
    setText('proglabel', els.progLabel, label);
    setStyle('progw', els.progFill, 'width', Math.round(clampNum(frac, 0, 1) * 100) + '%');
    setStyle('progc', els.progFill, 'background', color);
  }
}

function updateNotices(now) {
  if (state.resultUntil && now > state.resultUntil) { state.resultUntil = 0; setDisp('result', els.result, false); }
  if (state.announceUntil && now > state.announceUntil) { state.announceUntil = 0; setDisp('announce', els.announce, false); }
  if (state.notifyUntil && now > state.notifyUntil) { state.notifyUntil = 0; setDisp('notify', els.notify, false); }
  if (!state.notifyUntil) setDisp('notify', els.notify, false);
  // killfeed cleanup (5s lifetime, short opacity fade-out at the end)
  for (var i = feedItems.length - 1; i >= 0; i--) {
    var fi = feedItems[i];
    if (now > fi.until) { removeEl(fi.el); feedItems.splice(i, 1); continue; }
    var remain = fi.until - now;
    var fo = remain < 0.5 ? clampNum(remain / 0.5, 0, 1) : 1;
    if (fi._o !== fo) {
      fi._o = fo;
      try { fi.el.style.opacity = String(fo); } catch (e) { }
    }
  }
  // popup cleanup
  for (var j = popups.length - 1; j >= 0; j--) {
    if (now > popups[j].until) { removeEl(popups[j].el); popups.splice(j, 1); }
  }
  // buy message expiry
  if (ui.buy && buyState.msgUntil && now > buyState.msgUntil) {
    buyState.msgUntil = 0;
    if (els.buyMsg) { els.buyMsg.textContent = ''; cache.tbuymsg = ''; }
  }
  // roundEnd auto clear
  if (ui.roundEnd && state.roundEndUntil && now > state.roundEndUntil) {
    ui.roundEnd = false;
    if (CS.Game && CS.Game.round && CS.Game.round.phase !== 'end') hideResult();
  }
}

function updateFeedback(dt, now, p, r) {
  // flash channels (white + red), fade with frame dt
  flashWhite.amt = Math.max(0, flashWhite.amt - dt * 0.55);
  flashRed.amt = Math.max(0, flashRed.amt - dt * 2.4);
  if (flashWhite.amt < 0.004) flashWhite.amt = 0;
  if (flashRed.amt < 0.004) flashRed.amt = 0;
  setDisp('flashw', els.flash, flashWhite.amt > 0, 'block');
  setOpacity('flashw', els.flash, flashWhite.amt * 0.94);
  if (flashWhite.amt > 0) setStyle('flashwc', els.flash, 'background', flashWhite.color);
  setDisp('flashr', els.flashRed, flashRed.amt > 0, 'block');
  setOpacity('flashr', els.flashRed, flashRed.amt * 0.9);
  if (flashRed.amt > 0) setStyle('flashrc', els.flashRed, 'background', flashRed.color);

  // hitmarker
  var showHit = state.hitUntil > now;
  setDisp('hit', els.hitmarker, showHit, 'block');
  if (showHit) setClass('hitc', els.hitmarker, 'hud-hitmarker' + (state.hitHead ? ' hud-hs' : ''));

  // damage direction arcs
  for (var i = 0; i < els.dmgPool.length; i++) {
    var d = els.dmgPool[i];
    var remain = d.until - now;
    if (remain <= 0) { setDisp('dmg' + i, d.el, false); continue; }
    setDisp('dmg' + i, d.el, true, 'block');
    setOpacity('dmgo' + i, d.el, clampNum(remain / 0.75, 0, 1));
  }

  // low-health vignette pulse
  var hp = p ? Math.max(0, num(p.health, 100)) : 100;
  var vig = 0;
  if (state.started && !ui.main && p && p.alive && hp <= 35) {
    var t = 0.35 + 0.3 * Math.abs(Math.sin(now * 4.2));
    vig = clampNum(((35 - hp) / 35) * t + 0.15, 0, 0.9);
  }
  setOpacity('vig', els.vignette, vig);

  // flash effect also visible as overlay flash (already handled above)
  if (p && p.flashUntil > 0 && CS.Game && CS.Game.time !== undefined) {
    // game.js drives HUD.flash each frame for the flashbang; nothing extra needed
  }
}

function updateDeath(p, r) {
  var show = !!(state.started && !ui.main && !ui.matchEnd && p && !p.alive && (!r || r.phase !== 'over'));
  setDisp('death', els.death, show, 'block');
  if (show) {
    setText('deathk', els.deathTitle, state.lastKiller ? ('YOU WERE KILLED BY ' + state.lastKiller) : 'YOU WERE KILLED');
  }
}

function updateFps(dt) {
  var show = !!(state.started && settings.showFps && !ui.main && !ui.matchEnd);
  setDisp('fps', els.fps, show, 'block');
  if (!show) return;
  /* own fallback counter so the display is never stuck at 0 while CS.Perf warms up */
  state.fpsFrames = (state.fpsFrames || 0) + 1;
  state.fpsTimer = (state.fpsTimer || 0) + num(dt, 0);
  if (state.fpsTimer >= 0.5) {
    state.hudFps = Math.round(state.fpsFrames / state.fpsTimer);
    state.fpsFrames = 0;
    state.fpsTimer = 0;
  }
  var fps = state.hudFps || 0;
  try { var pf = Math.round(num(CS.Perf && CS.Perf.fps, 0)); if (pf > 0) fps = pf; } catch (e) { }
  if (DEV.hudFps >= 0) fps = DEV.hudFps;
  /* never show a stuck "FPS 0" when only a couple of frames ran (screenshot/loading) */
  setText('fps', els.fps, fps > 0 ? ('FPS ' + fps) : 'FPS --');
}

function updateRoundFlow(p, r, now) {
  if (!CS.Game) return;
  var phase = r ? String(r.phase || '') : '';
  var prev = state.prevPhase;
  var rNum = r ? Math.max(1, Math.floor(num(r.num, 1))) : 1;
  var planted = !!(r && r.bombPlanted);

  if (phase !== prev) {
    if (phase === 'freeze' || (prev === '' && phase === 'live')) {
      if (state.started) announceRound(rNum);
      hideResult();
      ui.roundEnd = false;
      state.roundEndUntil = 0;
    }
    if (phase === 'end' && prev !== 'end') {
      // game.js calls setResult() itself on endRound; use fallback only
      if (state.resultUntil < now) {
        var winner = (r && r.winner) || '';
        var reason = (r && r.reason) || '';
        var txt = winner === 'T' ? '恐怖分子获胜' : (winner === 'CT' ? '反恐精英获胜' : '回合结束');
        if (reason) txt += '\n' + reason;
        showResult(txt);
      }
      ui.roundEnd = true;
      state.roundEndUntil = now + 5.2;
    }
    if (phase === 'over') {
      if (!state.matchShown) openMatchEnd();
    }
    if (phase === 'live' && prev === 'end') { hideResult(); ui.roundEnd = false; }
    state.prevPhase = phase;
  }
  if (r && Math.max(1, Math.floor(num(r.num, 1))) !== state.prevNum && phase !== 'end') {
    if (state.started) announceRound(Math.max(1, Math.floor(num(r.num, 1))));
  }
  if (planted && !state.prevBomb && state.started) {
    announce('炸弹已安装 //  BOMB HAS BEEN PLANTED', 3.0);
  }
  state.prevBomb = planted;

  // match over detection (game.js sets round.matchOver during the end phase)
  var over = !!(CS.Game && (CS.Game.state === 'matchover' || (r && (r.matchOver || r.phase === 'over')) || (r && (num(r.scoreT, 0) >= 16 || num(r.scoreCT, 0) >= 16))));
  if (over && !state.matchShown) openMatchEnd();
  /* NOTE: never auto-close an externally opened matchEnd here (setMenu('matchEnd'));
     starting a new match resets it through startMatchFlow() / setMenu(null). */
}

function detectStarted() {
  var G = CS.Game;
  if (!state.started && G && G.state && G.state !== 'menu' && !ui.main) state.started = true;
  if (state.started && G && G.state === 'menu') state.started = false;
}

/* Optional, additive feedback hook: game.js does not publish a damage direction,
   so wrap CS.Game.damage once to know who hit the player (state is never changed;
   the original function is still called and its return value preserved). */
var hooksInstalled = { damage: false };
function ensureGameHooks() {
  var G = CS.Game;
  if (!G || hooksInstalled.damage) return;
  if (typeof G.damage !== 'function') return;
  var orig = G.damage;
  G.damage = function (target, amount, opts) {
    var res = orig.apply(this, arguments);
    safe(function () {
      if (!G.player || !target || target !== G.player) return;
      var p = G.player;
      var src = null;
      if (opts && opts.attacker && opts.attacker.pos) src = opts.attacker.pos;
      if (src) addDamageDir(src, p);
      else if (opts && opts.dir && typeof opts.dir.x === 'number') {
        var d = opts.dir, len = Math.sqrt(d.x * d.x + d.z * d.z) || 1;
        addDamageDir({ x: p.pos.x - (d.x / len) * 10, z: p.pos.z - (d.z / len) * 10 }, p);
      }
    }, 'hook:damage');
    return res;
  };
  hooksInstalled.damage = true;
}

function applyHudDemo(now) {
  if (!DEV.demo) return;
  if (DEV.demo === 'bomb') {
    setDisp('bombwarn', els.bombWarn, true, 'block');
    setDisp('bombtimer', els.bombTimer, true, 'block');
    setText('bombtimer', els.bombTimer, 'C4  0:35');
  } else if (DEV.demo === 'announce') {
    if (!state.announceUntil || state.announceUntil < now) announce('ROUND 3 — CT vs T', 60);
  } else if (DEV.demo === 'result') {
    if (!state.resultUntil || state.resultUntil < now) showResult('反恐精英获胜\n炸弹已拆除 — Bomb Defused');
  }
}

function doUpdate(dt) {  if (!booted || !root) return;
  dt = num(dt, 0);
  if (dt < 0) dt = 0;
  if (dt > 0.25) dt = 0.25;
  hudNow += dt;
  var now = realNow();
  detectStarted();
  ensureGameHooks();
  var G = CS.Game;
  var p = (G && G.player) || null;
  var r = (G && G.round) || null;

  var inGame = !!(state.started && !ui.main && !ui.matchEnd);
  setDisp('dgame', els.game, inGame, 'block');

  if (inGame) {
    if (p) { updateCrosshair(p); updateVitals(p, now); updateAmmo(p); }
    else setDisp('cross', els.cross, false);
    if (r) updateTop(p, r, now);
    updateProgress(p, r, dt, now);
    updateDeath(p, r);
  } else {
    setDisp('cross', els.cross, false);
    setDisp('death', els.death, false);
    setDisp('progress', els.progress, false);
    setDisp('bombwarn', els.bombWarn, false);
    setDisp('bombtimer', els.bombTimer, false);
    setOpacity('vig', els.vignette, 0);
  }
  updateRoundFlow(p, r, now);
  updateNotices(now);
  updateFeedback(dt, now, p, r);
  updateFps(dt);
  applyHudDemo(now);
  if (ui.buy) refreshBuy(false);
  if (ui.scoreboard) refreshScore(false);
  if (ui.settings) refreshSettings();
  radarTick(dt);

  if (state.pendingPixel) {
    if (CS.Engine) { applyPixelScale(); state.pendingPixel = false; }
  }
}

/* =========================================================================
   13. flash channels / feedback API
   ========================================================================= */
var flashWhite = { amt: 0, color: '#ffffff' };
var flashRed = { amt: 0, color: '#e01408' };

function addDamageDir(src, p) {
  if (!src || !p || !p.pos) return;
  var dx = num(src.x, 0) - num(p.pos.x, 0);
  var dz = num(src.z, 0) - num(p.pos.z, 0);
  var srcYaw = Math.atan2(dx, dz);
  var rel = srcYaw - num(p.yaw, 0);
  var deg = Math.round(rel * CS.RAD);
  // reuse a free slot, try to find an expired one
  var slot = null;
  var now = realNow();
  for (var i = 0; i < els.dmgPool.length; i++) {
    if (els.dmgPool[i].until <= now) { slot = els.dmgPool[i]; break; }
  }
  if (!slot) slot = els.dmgPool[(state.dmgIdx = ((state.dmgIdx || 0) + 1) % els.dmgPool.length)];
  slot.until = now + 0.8;
  slot.angle = deg;
  try { slot.el.style.transform = 'rotate(' + deg + 'deg)'; } catch (e) { }
}

/* =========================================================================
   14. input handling (capture phase; HUD owns menu keys)
   ========================================================================= */
function navKey(e) {
  var k = e && e.key;
  if (k) {
    k = String(k);
    if (k === 'Esc') return 'escape';
    if (k === 'Spacebar') return ' ';
    return k.length === 1 ? k.toLowerCase() : k.toLowerCase();
  }
  var c = (e && e.keyCode) || 0;
  if (c === 9) return 'tab';
  if (c === 27) return 'escape';
  if (c === 13) return 'enter';
  if (c === 32) return ' ';
  if (c >= 37 && c <= 40) return ['arrowleft', 'arrowup', 'arrowright', 'arrowdown'][c - 37];
  if (c >= 48 && c <= 57) return String(c - 48);
  if (c >= 65 && c <= 90) return String.fromCharCode(c + 32);
  return '';
}
function consume(e, hard) {
  if (!e) return;
  try { if (e.preventDefault) e.preventDefault(); } catch (er) { }
  try { if (e.stopPropagation) e.stopPropagation(); } catch (er) { }
  if (hard) { try { if (e.stopImmediatePropagation) e.stopImmediatePropagation(); } catch (er) { } }
}
function isPassKey(k) {
  if (!k) return true;
  if (/^f\d{1,2}$/.test(k)) return true;
  return k === 'shift' || k === 'control' || k === 'alt' || k === 'meta' || k === 'capslock' || k === 'contextmenu';
}
function isBlockingMenu() {
  return !!(ui.main || ui.buy || ui.pause || ui.help || ui.settings || ui.matchEnd);
}
function handleMenuKey(k) {
  if (ui.main) {
    if (k === '1' || k === 'enter' || k === ' ') startMatchFlow();
    else if (k === '2') openHelp('main');
    else if (k === '3') openSettings('main');
    return;
  }
  if (ui.settings) {
    if (k === 'escape' || k === 'enter') closeSettings();
    return;
  }
  if (ui.help) {
    if (k === 'escape' || k === 'enter' || k === ' ') closeHelp();
    return;
  }
  if (ui.buy) {
    if (k === 'escape' || k === 'enter' || k === 'b' || k === 'e') closeBuy();
    else if (k === 'arrowleft' || k === 'q') switchCat(-1);
    else if (k === 'arrowright') switchCat(1);
    else if (/^[1-9]$/.test(k)) buyIndex(parseInt(k, 10) - 1);
    return;
  }
  if (ui.pause) {
    if (k === 'escape') closePause();
    else if (k === '1') closePause();
    else if (k === '2') openSettings('pause');
    else if (k === '3') openHelp('pause');
    else if (k === '4') startMatchFlow();
    else if (k === '5') exitToMain();
    return;
  }
  if (ui.matchEnd) {
    if (k === '1' || k === 'enter') startMatchFlow();
    return;
  }
}
function onKeyDown(e) {
  if (!booted) return;
  var k = navKey(e);
  var blocking = isBlockingMenu();
  if (k === 'tab') {
    consume(e, true);
    if (!blocking && state.started) {
      if (ui.scoreboard) closeScore(); else openScore();
    }
    return;
  }
  if (blocking) {
    if (!isPassKey(k)) consume(e, true);
    handleMenuKey(k);
    return;
  }
  if (k === 'escape') {
    if (ui.scoreboard) { consume(e, true); closeScore(); openPause(); return; }
    consume(e, true);
    openPause();
    return;
  }
  if (k === 'b') {
    consume(e, true);
    openBuy();
    return;
  }
  // arrows within buy are handled above; nothing else is consumed during play
}
function onKeyUp(e) {
  if (!booted) return;
  var k = navKey(e);
  if (k === 'tab') {
    consume(e, true);
    if (ui.scoreboard) closeScore();
  }
}
function onMouseDownCapture(e) {
  if (!booted) return;
  if (!isBlockingMenu()) return;
  var t = e && e.target;
  var clickable = t && (t.__hudClick || (typeof t.className === 'string' && t.className.indexOf('hud-') >= 0 && (t.className.indexOf('hud-btn') >= 0 || t.className.indexOf('hud-cat') >= 0 || t.className.indexOf('hud-item') >= 0 || t.className.indexOf('hud-seg-btn') >= 0 || t.className.indexOf('hud-minus') >= 0 || t.className.indexOf('hud-plus') >= 0)));
  if (clickable) return;
  try { if (e.preventDefault) e.preventDefault(); } catch (er) { }
  try { if (e.stopPropagation) e.stopPropagation(); } catch (er) { }
}
function onContextMenu(e) {
  if (!booted) return;
  try { if (e.preventDefault) e.preventDefault(); } catch (er) { }
}
function bindInput() {
  if (!win.addEventListener) return;
  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('keyup', onKeyUp, true);
  win.addEventListener('mousedown', onMouseDownCapture, true);
  win.addEventListener('contextmenu', onContextMenu, true);
}

/* =========================================================================
   15. public API
   ========================================================================= */
HUD.version = '1.0.0';
HUD.settings = settings;
HUD.formatTime = fmtTime;
HUD.roundNum = function (r) { return Math.max(1, Math.floor(num(r && r.num, 1))); };
HUD.roundAnnounce = function (n) { return 'ROUND ' + Math.max(1, Math.floor(num(n, 1))) + ' — CT vs T'; };
HUD._els = els;
HUD._ui = ui;

HUD.saveSettings = function () { safe(saveSettings, 'saveSettings'); };
HUD.loadSettings = function () { safe(loadSettings, 'loadSettings'); };

HUD.init = function () {
  if (booted && root) return HUD;
  safe(function () {
    root = doc.getElementById ? doc.getElementById('hud') : null;
    if (!root) {
      root = doc.createElement('div');
      root.id = 'hud';
      var parent = doc.body || doc.documentElement;
      if (parent && parent.appendChild) parent.appendChild(root);
    }
    loadSettings();
    injectStyle();
    buildAll();
    bindInput();
    applyInitialSettings();
    refreshSettings();
    openMain();
    booted = true;
  }, 'init');
  booted = true;
  return HUD;
};

HUD.update = function (dt) { safe(function () { doUpdate(dt); }, 'update'); };

HUD.isMenuOpen = function () {
  if (!booted) return true;
  return !!(ui.main || ui.buy || ui.pause || ui.help || ui.settings || ui.scoreboard || ui.roundEnd || ui.matchEnd);
};

HUD.setMenu = function (name) {
  safe(function () {
    if (!booted) return;
    switch (name) {
      case 'main': openMain(); break;
      case 'buy': openBuy(); break;
      case 'pause': openPause(); break;
      case 'scoreboard': openScore(); break;
      case 'help': openHelp(ui.pause ? 'pause' : 'main'); break;
      case 'settings': openSettings(ui.pause ? 'pause' : 'main'); break;
      case 'matchEnd': openMatchEnd(); break;
      case 'roundEnd':
        ui.roundEnd = true;
        state.roundEndUntil = realNow() + 5;
        break;
      case null:
      case undefined:
      case 'none':
        closeAllMenus();
        break;
      default: break;
    }
  }, 'setMenu');
};

HUD.killfeed = function (killer, victim, weaponName, headshot) {
  safe(function () {
    if (!els.feed) return;
    var now = realNow();
    var row = mk('div', 'hud-feed-row', null);
    var kTeam = killer && killer.team;
    var vTeam = victim && victim.team;
    if (kTeam || vTeam) row.className = 'hud-feed-row ' + teamClass(kTeam || vTeam);
    if (killer) mk('span', 'hud-feed-k hud-n-' + teamClass(kTeam), row, actorName(killer));
    else mk('span', 'hud-feed-k hud-n-n', row, '世界');
    mk('span', 'hud-feed-w', row, ' [');
    mk('span', 'hud-feed-w', row, String(weaponName || '?'));
    if (headshot) mk('span', 'hud-feed-hs', row, ' HS');
    mk('span', 'hud-feed-w', row, '] ');
    mk('span', 'hud-feed-k hud-n-' + teamClass(vTeam), row, actorName(victim));
    els.feed.appendChild(row);
    feedItems.push({ el: row, until: now + 5 });
    while (feedItems.length > 6) {
      var old = feedItems.shift();
      removeEl(old && old.el);
    }
    // remember who killed the player for the death screen
    try {
      var p = CS.Game && CS.Game.player;
      if (p && victim === p) state.lastKiller = killer ? actorName(killer) : '世界';
      else if (p && victim && victim.name === p.name && (!killer || killer.name !== p.name)) state.lastKiller = killer ? actorName(killer) : '世界';
    } catch (e) { }
  }, 'killfeed');
};

HUD.notify = function (text, ms) {
  safe(function () {
    if (!els.notify) return;
    text = text === undefined || text === null ? '' : String(text);
    if (!text) {
      state.notifyUntil = 0;
      setDisp('notify', els.notify, false);
      return;
    }
    setText('notify', els.notify, text);
    setDisp('notify', els.notify, true, 'block');
    state.notifyUntil = realNow() + (num(ms, 2200) / 1000);
  }, 'notify');
};

HUD.hint = function (text) {
  safe(function () {
    if (!els.hint) return;
    text = text === undefined || text === null ? '' : String(text);
    setText('hint', els.hint, text);
    setDisp('hint', els.hint, !!text, 'block');
  }, 'hint');
};

HUD.setResult = function (winnerText) {
  safe(function () {
    if (!els.result) return;
    showResult(winnerText === undefined || winnerText === null ? '' : String(winnerText));
    if (ui.matchEnd) fillMatchEnd();
  }, 'setResult');
};

HUD.flash = function (amount, color) {
  safe(function () {
    amount = clampNum(num(amount, 0), 0, 1);
    if (amount <= 0) return;
    if (isRedColor(color)) {
      flashRed.amt = Math.max(flashRed.amt, amount);
      flashRed.color = rgbCss(color);
    } else {
      flashWhite.amt = Math.max(flashWhite.amt, amount);
      flashWhite.color = color ? rgbCss(color) : '#ffffff';
    }
  }, 'flash');
};

HUD.hitmarker = function (headshot) {
  safe(function () {
    state.hitUntil = realNow() + 0.16;
    state.hitHead = !!headshot;
  }, 'hitmarker');
};

HUD.damageDir = function (dir) {
  safe(function () {
    var p = CS.Game && CS.Game.player;
    if (!p) return;
    if (typeof dir === 'number') {
      var src = { x: p.pos.x + Math.sin(dir) * 10, z: p.pos.z + Math.cos(dir) * 10 };
      addDamageDir(src, p);
    } else if (dir && typeof dir === 'object') {
      if (typeof dir.x === 'number' && typeof dir.z === 'number') addDamageDir(dir, p);
      else if (dir.pos) addDamageDir(dir.pos, p);
    }
  }, 'damageDir');
};

/* convenience for other modules: current menu-ish state */
HUD.settingsOpen = function () { return ui.settings; };

/* =========================================================================
   16. boot — auto-init (game.js also calls CS.HUD.init(); idempotent)
   ========================================================================= */
try {
  if (doc && doc.getElementById && doc.getElementById('hud')) HUD.init();
} catch (e) {
  try { console.error('[hud] auto-init failed', e); } catch (_) { }
}

})(window.CS);
