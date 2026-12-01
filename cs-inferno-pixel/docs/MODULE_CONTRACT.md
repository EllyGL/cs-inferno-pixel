# de_inferno_pixel — 模块契约 (CONTRACT)

零依赖、单 HTML、经典 `<script>`（**不要用 ES module / import / require**，必须能 `file://` 双击运行）。
全局命名空间唯一：`window.CS`。每个模块通过 IIFE 挂到 `CS.xxx` 上。

## 0. 运行 / 验证方式

- 直接双击 `index.html`（开发期用 `dev.html` 也行，最终会打包成单文件 `cs_inferno.html`）。
- **本机没有可用浏览器自动化**（Edge headless 被沙箱挡住），所以每个模块必须自测：
  1. `node tools/headless.js --frames 120` 逻辑冒烟测试（Node 在 `C:\Users\itgadmin\.dsh\dsh-runtimes\dsh-next-primary-runtime\dependencies\node\bin\node.exe`，用全路径）。
  2. 语法检查：`node --check src/<file>.js`。
  3. 纯数据（地图）用 `python tools/preview_map.py` 输出俯视图 PNG。
- 不要修改别人的文件；不要新增 `<script>`；不要引用外部 CDN / 图片 / 字体。

## 1. 文件归属（写作用域）

| 文件 | 归属 | 内容 |
|---|---|---|
| `src/core.js` | LEAD | 数学 / WebGL 像素渲染器 / 碰撞 / 粒子 |
| `src/render2d.js` | LEAD | 无 WebGL 时的 Canvas2D 软件光栅化后备渲染器（同一套 CS.Engine API） |
| `src/game.js` | LEAD | 玩家、移动、回合、经济、炸弹、主循环、集成 |
| `index.html` | LEAD | 外壳、脚本顺序、错误覆盖层 |
| `src/map.js` | **MAPPER** | Inferno 几何 + 导航图 + 小地图数据（纯数据） |
| `src/weapons.js` | **WEAPONS** | 武器数据、后坐力/散布、开火判定、第一人称手臂枪模 |
| `src/grenades.js` | **NADES** | 投掷物物理与效果（HE/闪光/烟雾/燃烧瓶/诱饵） |
| `src/ai.js` | **BOTS** | 敌我 AI（导航、感知、交战、下包/拆包、丢雷） |
| `src/hud.js` | **HUD** | DOM HUD、雷达、记分板、购买菜单、菜单/过场、CSS |
| `src/audio.js` | **AUDIO** | WebAudio 合成音效（无音频文件） |

脚本加载顺序：core → audio → map → weapons → grenades → ai → hud → game。
其它模块在**函数内部**访问 `CS.Game`（可能尚未定义，不能顶层引用）。

## 2. 数学与工具（core.js 已提供，直接用）

```js
CS.V(x,y,z) / CS.vadd / vsub / vscale / vmul / vdot / vcross / vlen / vdist / vdist2
CS.vnorm / vclone / vlerp / CS.clamp(v,a,b) / CS.lerp(a,b,t) / CS.rand(a,b) / CS.randInt(a,b) / CS.pick(arr)
CS.DEG / CS.RAD / CS.angWrap(a) / CS.angDiff(a,b) / CS.hypot2(x,z)
CS.dirFromAngles(yaw,pitch) / CS.anglesFromDir(dir) / CS.hexToRGB(0xRRGGBB) / CS.rgbToCSS(rgb)
```
坐标：**米**，Y 向上，地面 y=0。yaw=0 朝向 +Z；`forward = (sin yaw*cos pitch, sin pitch, cos yaw*cos pitch)`。
（即 yaw 增加 = 向右转。俯仰正 = 向上看。）

## 3. 渲染器 API（core.js）

```js
CS.Engine.init(canvas)                  // 已由 game.js 调用
CS.Engine.buildWorld(solids)            // 静态世界；solids: [{x,y,z,w,h,d,color,rotY?,collide?}]
CS.Engine.setCamera(eyePos, yaw, pitch, fovDeg)
CS.Engine.beginFrame(); CS.Engine.drawWorld()
CS.Engine.drawBox(cx,cy,cz, sx,sy,sz, colorHex, {rotY,rotX,alpha,emissive,fog})
CS.Engine.drawBillboard(pos, w, h, colorHex, alpha, kind, additive)
   // kind: 0=软圆 1=烟 2=火 3=辉光(加色) 4=硬圆；additive=true 则加色混合
CS.Engine.drawBeam(from, to, width, colorHex, alpha)   // 加色混合的枪线/激光
CS.Engine.beginViewmodel(fovDeg); ...drawBox...; CS.Engine.endViewmodel()
   // 视图模型坐标：相机空间，x 右, y 上, z 向前(负值在前面)。depth 已被清空，永远盖在世界之上。
CS.Engine.endFrame(flashAmount, [r,g,b])  // 低分辨率 blit + 全屏闪光覆盖
CS.Engine.project(worldPos) -> {x,y,z,visible}   // 世界点 -> CSS 像素（HUD 标记用）
CS.Engine.right / .forward / .up / .eye / .lrW / .lrH
CS.Collide.raycast(origin, dir, maxDist) -> {hit, dist, point, normal, solid}
CS.Collide.segmentClear(a, b) -> bool
CS.Collide.groundY(x, z, fromY) -> y
CS.Collide.pointSolid(x,y,z) -> bool
CS.Collide.moveActor(actor, dx,dy,dz, stepH) -> {onGround}   // 已处理上台阶
CS.Particles.emit({pos, count, dir, speed, spread, life, size, grow, color, kind, drag, gravity, fade})
CS.Particles.update(dt); CS.Particles.draw(E); CS.Particles.clear()
```

## 4. 共享实体（game.js 创建并维护）

### Actor（玩家和 bot 同构）
```js
{
  id: int, name: 'P1'|'BOT ...', team: 'T'|'CT', isBot: bool,
  pos: {x,y,z},          // 脚底中心（y = 脚底高度！渲染时用 pos.y + 高度）
  vel: {x,y,z},
  yaw, pitch,            // 视线
  radius: 0.36, height: 1.75, eyeHeight: 1.62,   // crouch 时 height=1.30, eyeHeight=1.12
  crouching: bool, walking: bool, onGround: bool,
  health: 100, armor: 0, helmet: bool, alive: bool,
  money: 300,
  weapon: null,          // 当前武器实例（weapons.js 定义）
  slots: { primary: id|null, secondary: id|null, knife: true },
  grenades: { he:0, flash:0, smoke:0, molly:0, decoy:0 },
  selectedGrenade: null, // 'he'|'flash'|'smoke'|'molly'|'decoy'
  kills:0, deaths:0, assists:0,
  hasBomb: bool, hasKit: bool,
  flashUntil: 0, flashStrength: 0,
  // AI 写入的唯一入口（game.js 消费）：
  intent: { moveX:0, moveZ:0, wantFire:false, wantReload:false, aimYaw, aimPitch,
            wantJump:false, wantCrouch:false, wantWalk:false, wantUse:false,
            targetId:null, wantGrenade:null /*类型*/, grenadeUnderhand:false }
  ai: {}                 // ai.js 自有状态
}
```
- `pos.y` 是**脚底**。eye = pos.y + eyeHeight。
- 玩家输入由 game.js 直接写进 `intent`（AI 与玩家走同一套消耗逻辑）。

### 游戏时间 / 快照
```js
CS.Game.time            // 秒，单调
CS.Game.actors          // Actor[]
CS.Game.player          // Actor
CS.Game.round = { phase:'freeze'|'live'|'end'|'over', timer, num, scoreT, scoreCT, bombPlanted, bombTimer, winner }
CS.Game.input           // {mouseDX, mouseDY, ...} 由 game.js 维护
CS.Game.difficulty      // 1..3（AI 难度）
CS.Game.reset()         // 新回合
CS.Game.startMatch(opts)
CS.Game.pause() / resume() / togglePause() -> bool paused
CS.Game.feed(killer, victim, weaponName, headshot, [assister])
CS.Game.notify(text)    // 中央提示（HUD 显示）
```

## 5. game.js 提供给所有模块的 API（必须按此调用，不要自己扣血/扣钱）

```js
CS.Game.damage(target, amount, opts)
   // opts: {headshot, hitPos, attacker, weaponName, isExplosion, isFire, dir}
   // 返回实际伤害；内部处理护甲、死亡、击杀播报、经济奖励、CS.HUD.killfeed
CS.Game.raycastActors(origin, dir, maxDist, ignoreActorId) -> {actor, dist, point, headshot} | null
CS.Game.raycastAll(origin, dir, maxDist, ignoreIds)        // 世界+角色，返回最近的 {type:'world'|'actor', ...}
CS.Game.applyExplosion(pos, {radius, damage, attacker, weaponName})
CS.Game.applyFlash(attacker, pos, {maxDuration, radius})   // 内部对所有 actor 做 LOS/视锥判定
CS.Game.plantBomb(actor) / CS.Game.defuseBomb(actor) / CS.Game.bombInfo()
CS.Game.setWeapon(actor, weaponId) / CS.Game.reload(actor)
CS.Game.pickupGrenade(actor, type)      // 由 nades 调用
CS.Game.shake(amount)                   // 屏幕震动
CS.Game.hint(actor, text)               // 交互提示（"按住 E 拆除炸弹"）
CS.Game.teamAlive(team) -> int
CS.Game.addMoney(actor, amount)
CS.Game.onWeaponFired(actor, weaponDef) // 供 AI 听觉、HUD、诱饵响应

// 购买：
CS.Game.buy(actor, itemId) -> {ok:bool, msg:string}
   // itemId = CS.Weapons.DEFS 里的武器 id，或 'armor'|'armor_helmet'|'kit'|'he'|'flash'|'smoke'|'molly'|'decoy'
CS.Game.canBuy(actor) -> bool      // 回合冻结期 / 购买区 / 20s 内
```

## 6. weapons.js 必须提供

```js
CS.Weapons.DEFS = { ak47: {...}, m4a4: {...}, ... }   // 含 knife
CS.Weapons.DEF_ORDER = ['glock','usp','p250','deagle','mp9','mac10','ak47','m4a4','nova','awp']
CS.Weapons.getDef(id) -> def | null
CS.Weapons.give(actor, id, {fullAmmo})   // 建立 actor.weapon 实例
CS.Weapons.update(dt)                     // 冷却、后坐力回复、换弹、散布、视图模型动画
CS.Weapons.tryFire(actor)                 // 由 game.js 每帧根据 intent.wantFire 调用（内部判冷却/弹药/自动）
CS.Weapons.tryReload(actor)
CS.Weapons.switchTo(actor, slotName)      // 'primary'|'secondary'|'knife'
CS.Weapons.drawViewmodel()                // game.js 在 beginViewmodel 后调用
CS.Weapons.hudInfo(actor) -> {name, ammo, reserve, reloading:bool, progress}
CS.Weapons.spreadOf(actor) -> 准星散布半径(像素参考值, 0..1)
CS.Weapons.resetPlayerLoadout(actor, team) // 回合开始：给默认手枪+刀
```
武器实例：
```js
{ id, def, ammo, reserve, cooldown:0, reloading:0, shotIndex:0, spread:0,
  recoilPitch:0, recoilYaw:0,  kick:0, bob:0, zoom:0 }   // 字段可扩展
```
**后坐力硬性要求**：连续射击时 `actor.pitch/yaw` 必须被弹道图案推动（AK 前 10 发向上+左右摆，之后左右横跳），停火后以速度回复（CS 式：视线自动回落一部分），并叠加视图模型后踢 + 屏幕微震。移动/跳跃时散布放大。

## 7. grenades.js 必须提供

```js
CS.Nades.PRICES = {he:300, flash:200, smoke:300, molly:400, decoy:50}
CS.Nades.TYPES = ['he','flash','smoke','molly','decoy']
CS.Nades.give(actor, type, n)
CS.Nades.select(actor, type) -> bool        // 切到投掷准备（actor.selectedGrenade）
CS.Nades.hasSelected(actor) -> bool
CS.Nades.throwSelected(actor, underhand)    // 玩家/AI 都调这个
CS.Nades.update(dt)
CS.Nades.draw()                             // game.js 在 drawWorld 之后调用
CS.Nades.clear()
CS.Nades.sightBlocked(a, b) -> bool         // 烟雾遮挡判定（AI 与闪光都用）
CS.Nades.activeSmokes() -> [{pos, radius, until}]
CS.Nades.fireAt(pos) -> bool                // 该点是否在燃烧中
CS.Nades.hudInfo(actor) -> {selected, counts}
```
机制要求（CS 向）：HE（1.6s 引信，范围伤害+衰减，爆炸粒子+音效+震屏）；Flash（1.6s，白屏按视线/距离/角度衰减，可被墙挡）；Smoke（1.6s 起爆，18s 烟雾球半径 3.2m，遮挡视线，多层 billboard）；Molotov（落地即破，燃烧 7s，范围 DPS，火苗粒子，可烧退 AI）；Decoy（落地后 15s 播放假枪声，可被子弹/爆炸摧毁）。全部有弹跳物理（`CS.Collide.raycast`，restitution≈0.45，摩擦），落地摩擦滚动。

## 8. ai.js 必须提供

```js
CS.AI.init(difficulty)
CS.AI.update(dt)        // 每帧写所有 isBot actor 的 intent；不得直接改 pos/health
CS.AI.reset()           // 新回合：分配角色/目标
CS.AI.debugInfo()
```
要求：A* 走 `CS.MAP.nav`（不要自己写寻路网格）；视野 100° 锥 + LOS（`CS.Collide.segmentClear` + `CS.Nades.sightBlocked`）+ 听觉（枪声 ±）；难度 1-3 影响反应时间/瞄准误差/压枪；T 方带包推进下包，CT 方守点/回防/拆包；能丢 HE/闪光/烟雾；会卡点时左右拉枪、撤退、蹲；队友不互堵（允许轻微避让）。禁止每帧全图 A*（用路径缓存 + 重寻路节流）。

## 9. hud.js 必须提供

```js
CS.HUD.init()                  // 建 DOM + <style>
CS.HUD.update(dt)              // 每帧，读取 CS.Game / CS.Nades / CS.Weapons / CS.MAP
CS.HUD.killfeed(killer, victim, weaponName, headshot)
CS.HUD.notify(text, ms)
CS.HUD.hint(text)              // 交互提示，"" 清除
CS.HUD.setMenu(name)           // 'main'|'buy'|'pause'|'scoreboard'|'help'|'roundEnd'|null
CS.HUD.isMenuOpen() -> bool    // game.js 据此决定是否锁鼠标/吃输入
CS.HUD.flash(amount, [r,g,b])  // 受伤红闪 / 闪光白闪（叠加）
CS.HUD.hitmarker(headshot)
CS.HUD.setResult(winnerText)   // 回合/比赛结束横幅
```
包含：准星（随散布变化）、血量/护甲、弹药、金钱、回合倒计时、比分、击杀播报、雷达（2D canvas，俯视小地图 + 玩家朝向 + 队友/可见敌人/炸弹）、下包进度条、买枪菜单（数字键/鼠标）、记分板、主菜单（难度、鼠标灵敏度、像素缩放、音量）、暂停、帮助（操作说明）、死亡提示、命中标记、低血量红边。必须：无外部资源、`image-rendering: pixelated`、像素风 UI、可在 1280x720 下正常显示。

## 10. audio.js 必须提供

```js
CS.Audio.init()                    // 首次用户手势后调用；内部可延迟
CS.Audio.play(name, opts)          // opts: {pos, volume, rate, pan}（3D 位置衰减 + 左右声道）
CS.Audio.setVolume(v)  / CS.Audio.getVolume()
CS.Audio.ambience(on)  / CS.Audio.stopAll()
```
音色名（缺失的 key 必须静默不报错）：`shot_pistol shot_rifle shot_smg shot_shotgun shot_sniper shot_silenced knife_swing knife_hit reload_out reload_in reload_bolt dry_fire footstep jump land hit_flesh hit_head armor_hit impact_wall impact_dirt grenade_throw grenade_bounce pin_pull explosion flash_pop smoke_pop smoke_hiss fire_crackle bomb_beep bomb_plant bomb_beep_fast defuse_start defuse_done round_start round_win round_lose buy_click ui_hover ui_click whizz decoy_shot awp_zoom kill_ding headshot_ding`

## 11. map.js 契约（纯数据，不能调用渲染/游戏 API）

```js
CS.MAP = {
  name: 'de_inferno',
  bounds: {min:{x,y,z}, max:{x,y,z}},
  solids: [{ x,y,z, w,h,d, color:0xRRGGBB, rotY:0, collide:true }],  // 中心点坐标
  decor:  [{ ...same, collide:false }],                              // 纯装饰，不碰撞
  spawns: { T:[{x,y,z,yaw}], CT:[{x,y,z,yaw}] },                     // y = 脚底
  sites: { A:{ center:{x,y,z}, plantRadius:4.5, label:'A' }, B:{...} },
  buyzones: { T:{ center:{x,y,z}, radius:8 }, CT:{...} },
  nav: { nodes:[ {id, x,y,z, cover:0|1, site:'A'|'B'|null, name:'banana'|...} ],
         links:[ [id,id], ... ] },   // 无向、双列都写，必须可走（不穿墙，楼梯/落差≤0.45m 或已建台阶）
  callouts: [{name, x, z}],
  lights: { sun:{x,y,z}, ambient:0.55 },
  sky: 0x1a1f2b
}
```
约束：所有 `solids` 必须**轴对齐箱体**（rotY 仅装饰用，碰撞按 AABB 处理）。地面/墙/箱子都要有 `solids`（玩家靠向下 raycast 找地面）。禁止把几何悬空造成无法到达。地图范围约 x∈[-32,32], z∈[-30,30]，y∈[-3,14]。

### Inferno 布局简图（建议坐标，可微调但要保持拓扑）
```
z=+30  ┌───────────────────────────────┐
       │ graveyard     CT spawn        │
       │  (28,20)      (-9,22)         │
       │        A site  (24,14)        │
       │  pit(16,13)        boiler(30,6)│
 z=+6  │  A short (14,7)  ── mid ──     │
       │                    mid (7,0)  │
       │   B site (-25,-3)             │
       │     banana  ╲     apartments  │
       │              ╲    (21,-8)     │
 z=-30 │              T spawn (6,-26)  │
       └───────────────────────────────┘
```
三条 T 进攻线：banana→B，mid→A short/ CT，apartments→A（二楼/阳台）。
CT 可从 spawn 分别支援 A / B / mid。必须包含：A 包点、B 包点、banana、mid、top mid、arch、A short、apps、balcony、pit（低 -2.2m）、graveyard、boiler、ruins、construction、CT 转角。
`nav.nodes` 至少 70 个、覆盖全部通路与包点；`links` 保证连通（T spawn 能到 A 和 B，CT spawn 能到 A/B/mid）。

## 12. 规则（game.js 实现，HUD/AI 需知道）

- 5v5：玩家 + 4 名 CT bot vs 5 名 T bot。先到 16 回合获胜（最大 30 回合）。
- 回合：冻结 3s → 1:55 战斗；炸弹 40s；拆包 10s（有钳 5s）。
- 胜利：团灭对方 / 炸弹爆炸（T）/ 拆除（CT）/ 时间到（CT，且未下包）。
- 经济：初始 800，上限 16000。击杀 +300（步枪）/ +600（AWP）/ +900（刀）；胜 +3250；败 1400/1900/2400/2900/3400；下包 +300 给包匪、全队 +800；拆包 +300。
- 冻结点购买，出生点购买区，出生 20s 内可买。

## 13. 编码规范

- 纯 JS（ES2017 可用），严格模式 IIFE，`var/let/const` 随意；**禁止** ES module、外部请求、`eval`。
- 热路径不要每帧 new 大量对象（粒子/弹药等可用对象池），60fps 目标：`320x180` 分辨率下 draw call < 400。
- 所有模块顶层不得依赖 `CS.Game`/`CS.HUD` 已存在；在函数内部取，且做 `if (!CS.Game) return;` 守卫。
- 出错不能静默崩：入口函数 try/catch 并 `console.error`，HUD 的 `CS.HUD` 若不存在就跳过。
- 用 `CS.Game.time` 作为时间基准；自己也维护 `dt`。
- 写完必须跑 `node --check`，逻辑模块跑 `node tools/headless.js --frames 200` 无异常。
