# de_inferno_pixel — 像素风网页 CS（de_inferno）

一个**单文件、零依赖**的浏览器第一人称射击游戏：用原生 WebGL 手写渲染器复刻《反恐精英》的 de_inferno，
包含 5v5 人机对战、完整投掷物、CS 式后坐力弹道、经济与回合系统、像素风 HUD。
没有引擎、没有贴图、没有外部资源——所有几何、音效（WebAudio 合成）、UI 都是代码生成的。

> 双击 `cs_inferno.html` 即可游玩（约 440 KB，内联全部代码）。
> 没有 WebGL 的机器会自动切换到内置的 Canvas2D 软件渲染器，同样能玩。

![游戏画面](docs/screenshots/gameplay.png)

## 目录

- [快速开始](#快速开始)
- [操作](#操作)
- [玩法与规则](#玩法与规则)
- [特性](#特性)
- [渲染后端](#渲染后端)
- [工程结构](#工程结构)
- [构建与测试](#构建与测试)
- [调试参数](#调试参数)
- [已知限制](#已知限制)
- [License](#license)

## 快速开始

| 方式 | 说明 |
|---|---|
| **直接玩** | 双击 `cs_inferno.html`（单文件，无需服务器/联网） |
| 开发版 | 双击 `index.html`（按 `src/*.js` 分模块加载，改完刷新） |
| GitHub Pages | 仓库 Settings → Pages → Source: `main` / `/ (root)`；仓库内置 `.github/workflows/pages.yml` 也会在推送后自动部署 |

首次进入点「开始游戏」会锁定鼠标；`Esc` 暂停并释放鼠标。

![地图俯视](docs/screenshots/map-topdown.png)

*上方为 de_inferno 复刻布局的俯视验证图（A/B 包点、香蕉道、中路、公寓、坑、墓地等），由 `tools/preview_map.py` 生成。*

## 操作

| 按键 | 功能 |
|---|---|
| `WASD` | 移动 |
| 鼠标 | 瞄准 / 左键开火 |
| 右键 | AWP 开镜；拿着投掷物时切换低抛 |
| `Shift` | 静步（无脚步声、更准） |
| `Ctrl` / `C` | 蹲下（更准、后坐力更小、更矮） |
| `Space` | 跳跃 |
| `R` | 换弹 |
| `1` / `2` / `3` | 主武器 / 手枪 / 刀 |
| `4`–`8` | HE 手雷 / 闪光弹 / 烟雾弹 / 燃烧瓶 / 诱饵弹 |
| `E` | 下包 / 拆包（按住）；靠近掉落的炸弹可拾取 |
| `B` | 购买菜单（冻结期 / 出生区 / 回合前 20 秒） |
| `Tab` | 记分板（按住） |
| `Esc` | 暂停 / 设置 |
| `M` | 静音 |
| `V` | 切换画质（兼容渲染下为内部分辨率 2x–6x） |

## 玩法与规则

- **5 v 5**：你 + 4 名 CT 队友 AI vs 5 名 T 敌人 AI，地图为 de_inferno 复刻布局：
  A/B 包点、香蕉道、中路、Top Mid、Arch、A 小、公寓/阳台、坑、墓地、锅炉房、废墟/工地。
- **回合**：冻结 3s → 1:55 战斗；炸弹 40s；拆包 10s（拆弹器 5s）。
  团灭 / 炸弹爆炸 / 拆包 / 超时判定胜负；已下包时，即使 T 方团灭，CT 仍需拆包。**先到 16 分**获胜。
- **经济**：初始 $800，上限 $16000；击杀 +$300（AWP +$600，刀 +$900）、
  胜 +$3250、连败补偿 $1400–3400、下包/拆包 +$300。
- **武器**：Glock-18 / USP-S / P250 / 沙漠之鹰 / MP9 / MAC-10 / AK-47 / M4A4 / Nova / AWP / 刀。
- **投掷物**：HE（1.6s 引信、范围衰减伤害）、闪光（按角度/距离/遮挡白屏）、
  烟雾（18s，遮挡 AI 视线）、燃烧瓶（7s 火区持续伤害，AI 会退避）、诱饵（假枪声，可被打掉）。

## 特性

- **后坐力**：每把枪有独立的 CS 式弹道图案（AK 前 8 发上抬后 S 形横摆），
  连发时准星被真实推动，停火后指数回落；叠加枪模后踢、镜头抖动、准星扩散。
  移动/跳跃/蹲伏会改变散布。
- **AI**：导航图 A*、100° 视野锥 + 视线/烟雾遮挡 + 听觉；难度 1–3 影响反应、瞄准误差、压枪；
  T 方带包推进下包并守包，CT 方守点/回防/拆包；会拉枪、卡点、蹲、丢烟闪火。
- **HUD**：动态准星、雷达（队友/可见敌人/炸弹）、击杀播报、比分与存活点、
  炸弹计时与提示、命中标记、受伤方向、闪光白屏、低血红边、购买菜单、记分板、暂停/设置/帮助、结算。
- **音效**：全部由 WebAudio 实时合成（枪声、脚步、爆炸、闪光耳鸣、燃烧、无线电提示音、回合胜负等 40+ 音效）。
- **两种渲染后端**：WebGL（完整体验）与 Canvas2D 软件光栅化（无 GPU 兜底），自动切换。

## 渲染后端

| 后端 | 文件 | 说明 |
|---|---|---|
| WebGL | `src/core.js` | 自研像素渲染器：低分辨率 FBO + NEAREST 放大 + 颜色量化；盒体几何、平面着色、雾、billboard 粒子、曳光、第一人称枪模 |
| Canvas2D | `src/render2d.js` | 无 WebGL 时自动启用：按盒体排序的画家算法、地面/天花板底层预绘制、billboard 与不透明几何按深度合并、自适应分辨率 |

![渲染对比](docs/screenshots/renderers.png)

强制兼容模式：地址后加 `?render=2d`。
不确定为什么没有 WebGL？双击 `webgl_check.html`，它会检测并给出开启步骤
（Edge：`edge://settings/system` → 使用图形加速；或 `edge://flags` 里开启 SwiftShader 软件 WebGL）。

## 工程结构

```
cs_inferno.html          # 构建产物：单文件游戏（内联全部 src）
index.html               # 开发外壳（<script> 分模块加载）
webgl_check.html         # 图形能力诊断页
src/
  core.js                # 数学 / WebGL 像素渲染器 / AABB 碰撞 / 粒子
  render2d.js            # Canvas2D 软件渲染后备引擎（同一套 API）
  game.js                # 玩家控制、物理、回合/经济/炸弹、伤害、主循环
  map.js                 # de_inferno 几何 + 导航图 + 小地图数据（纯数据）
  weapons.js             # 武器数据、后坐力/散布、命中判定、第一人称枪模
  grenades.js            # 投掷物物理与全部效果
  ai.js                  # 敌我 AI
  hud.js                 # HUD / 菜单 / 雷达 / 记分板 / 购买
  audio.js               # WebAudio 程序化合成音效
tools/
  build.js               # 内联打包成单文件
  headless.js            # 无浏览器逻辑测试（假 DOM/WebGL + 仿真）
  smoke_html.js          # 单文件构建校验
  preview_fp.py          # 离线第一人称光栅化预览（验证地图几何）
  preview_map.py         # 俯视地图预览
  self_*.js              # 各模块自测脚本
docs/
  MODULE_CONTRACT.md     # 模块接口契约（多人/多 agent 协作规范）
  screenshots/
```

## 构建与测试

需要 **Node.js 18+**（地图预览脚本还需要 Python 3 + Pillow）。

```bash
node tools/build.js                 # 重新生成 cs_inferno.html
node tools/smoke_html.js            # 校验单文件构建（无外部依赖、可解析）
node tools/headless.js --frames 900 # 逻辑/物理/AI/回合 冒烟测试
node tools/headless.js --frames 5 --map   # 导出 tools/map.json
python tools/preview_map.py               # 俯视地图 PNG
node tools/self_weapons.js                # 武器/后坐力单测
node tools/self_nades.js                  # 投掷物单测
npm run test:ai:flow                      # 既测独立回防，也跑固定种子的 5v5 长局
npm run test:ai:flow -- --seed 42          # 复跑指定种子（默认 1；范围 0–4294967295）
npm run test:ai:flow -- --retake-only      # 只测 A/B 回防、拆包及回合判定边界
```

独立场景要求 CT 机器人在 A、B 两个包点分别完成有／无拆弹器的拆包。5v5 长局另测下包、
交战、回合结算和移动异常；回防观测会列入报告，但不因某场自由对局没有出现回防机会而失败。

## 调试参数

`index.html` / `cs_inferno.html` 支持的 URL 参数（便于截图与排查）：

| 参数 | 作用 |
|---|---|
| `?autoplay=1` | 自动开局 |
| `&ff=30` | 快进 30 秒模拟 |
| `&weapon=ak47` | 给玩家指定武器 |
| `&cam=x,y,z,yawDeg,pitchDeg` | 固定相机 |
| `&nomodel=1` / `&noactors=1` / `&nosky=1` / `&noworld=1` | 分层渲染，便于隔离问题 |
| `&menu=buy\|settings\|help\|scoreboard\|pause\|matchEnd` | 直接打开界面 |
| `&diag=1` | 显示渲染诊断（模式、内部渲染分辨率、绘制数、帧耗时） |
| `&render=2d` | 强制 Canvas2D 兼容渲染 |
| `&c4at=x,y,z` | 在指定位置伪造一个已安放炸弹（测试深度排序） |

## 已知限制

- 玩家固定为 CT 阵营（T 方为 AI）；纯 AI 观战对局中 T 方偏强，人类参战可平衡。
- 画面为扁平盒体渲染，没有贴图/骨骼动画（像素风取舍）。
- 无网络联机。

## License

[MIT](LICENSE) © de_inferno_pixel contributors

> 本项目与 Valve / Counter-Strike 无隶属关系，仅为玩法与地图布局的致敬实现；不包含任何原版素材。
> 开发过程采用多 agent 协作：核心引擎/主循环 + 地图/AI/武器/投掷物/HUD/音效 分别独立开发后集成。
