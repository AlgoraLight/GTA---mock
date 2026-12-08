# NEON BAY（霓虹湾）

GTA 风格的 3D 开放世界游戏，运行在浏览器里。玩家在一座虚构的海滨城市中自由活动：步行、抢车、驾驶、射击、接任务、被通缉、甩掉警察。城市、车辆、人物、贴图、音效、音乐全部由代码程序化生成，仓库不含任何二进制素材。

TypeScript + Three.js + Vite，构建产物是一个单独的 HTML 文件。

> **状态：可以完整游玩。** 开局 → 7 个任务的主线 → 支线（出租车、暴走挑战、特技坡道）→ 通缉与逃脱（路障、直升机、特警）→ 被浪费或被捕后重生 → 存档与读档，都有端到端测试覆盖。声音、手感与难度还需要人来检验；已知问题与设计目标之间的差距见 [docs/progress.md](docs/progress.md)。

## 内容

- 一座程序化生成的海滨城市：市中心、霓虹街区、公园、港区堆场、沙滩、栈桥与摩天轮、跨湾大桥，带完整的昼夜循环（夜里亮起路灯、车灯、窗灯与霓虹）。
- 步行（冲刺、跳跃、越肩瞄准）、5 种武器、9 种车型（都能抢），街机式驾驶手感。
- 街道生活：沿车道行驶并等红绿灯的车流、按信号灯过街的行人、听到枪声会四散逃跑的人群、能撞飞的街道设施。
- 通缉 1–5 星：步警贴身逮捕、警车沿路网追撞；3 星起在前方的路上设路障，4 星起直升机带着探照灯在上空跟踪，5 星特警防暴车赶到、下车围捕。甩开视线后消星、喷漆店消星；被浪费或被捕后在医院或警局外重生。
- 7 个任务组成的主线，从替人偷车一路做到与黑帮头目摊牌；15 个隐藏包裹，武器店、喷漆店、安全屋存档。
- 支线：坐上出租车按 `E` 接送乘客，帮派地盘上有三处限时暴走挑战，城里还有五条特技坡道等着飞跃。
- 车内电台：三套实时合成的音乐（合成器浪潮、嘻哈、浩室），按 `T` 切台。
- 雷达与全图：在地图上点一下设路径点，显示沿路网算出的路线。设置界面可以调鼠标灵敏度、三个音量与 Y 轴反转，界面有中英文两套。

## 画面

| | |
|---|---|
| ![标题画面](docs/screenshots/title.jpg) | ![白天的街道](docs/screenshots/day-street.jpg) |
| ![驾驶](docs/screenshots/drive-day.jpg) | ![飞过湖面的特技跳跃](docs/screenshots/sunset-jump.jpg) |
| ![夜里的霓虹街区](docs/screenshots/neon-night.jpg) | ![五星级通缉：站在直升机的探照灯里](docs/screenshots/night-chase.jpg) |
| ![夜间驾驶](docs/screenshots/drive-night.jpg) | ![港口上空的警用直升机](docs/screenshots/night-helicopter.jpg) |
| ![三星级通缉：前方的路障](docs/screenshots/day-roadblock.jpg) | ![银行大劫案](docs/screenshots/night-bank.jpg) |
| ![港口突袭](docs/screenshots/dusk-port-raid.jpg) | ![科斯塔的暴走挑战](docs/screenshots/dusk-rampage.jpg) |

## 运行

需要支持 WebGL 2 的桌面浏览器（Chrome / Edge），键鼠操作。

### 直接玩构建产物

`dist/index.html` 是自包含的单个文件：双击即可打开，不需要服务器，也不联网。存档写在浏览器的 localStorage 里。

### 从源码运行

需要 Node.js ≥ 22.12。

```
npm install
npm run dev
```

然后打开终端里打印的地址（默认 `http://localhost:5173`）。地址加上 `?debug` 会暴露调试接口 `window.__neonbay`，用法见 [docs/progress.md](docs/progress.md) 的「调试方法」。

## 操作

| 按键 | 功能 |
|------|------|
| `W A S D` / 方向键 | 移动、驾驶 |
| 鼠标 | 视角（进入游戏后鼠标被锁定，按 `Esc` 释放并暂停） |
| `Shift` / `Space` | 冲刺 / 跳跃（车里是手刹） |
| 左键 / 右键 | 出拳或射击 / 瞄准（车里按住右键向后看） |
| `F` | 上车、抢车、下车 |
| `1`–`5`、滚轮 | 切换武器 |
| `R` | 换弹 |
| `E` | 互动（武器店、喷漆店、安全屋；出租车上开始出租车任务） |
| `T` | 切换电台（车内） |
| `H` | 喇叭 |
| `M` / `Tab` | 全图（点击地图设置路径点） |
| `Esc` | 暂停 |
| `/` | 操作说明 |
| `F5` | 快速存档 |
| `Enter` | 跳过对白 |

## 命令

| 命令 | 作用 |
|------|------|
| `npm run dev` | 启动开发服务器 |
| `npm run typecheck` | TypeScript 全量类型检查 |
| `npm test` | 单元测试（Vitest） |
| `npm run build` | 类型检查后构建，产出单文件 `dist/index.html` |
| `npm run smoke` | 端到端冒烟测试：用本机的 Chrome / Edge 跑完游戏场景并实测帧率 |
| `npm run smoke:dist` | 对构建产物跑冒烟（经本地 HTTP 服务打开） |
| `npm run smoke:file` | 对构建产物跑冒烟（`file://` 直接打开，等同于双击文件） |
| `npm run shots` | 在固定的位置与时刻摆好场景截展示图（不是测试），产出在 `smoke-out/` |

冒烟测试需要本机装有 Chrome 或 Edge。其它参数（显示窗口、截图、反复跑单个场景）见 `tools/smoke.mjs` 开头的说明。

## 文档

- [docs/design.md](docs/design.md)：游戏设计——城市、系统、任务与操作的设计目标。
- [docs/architecture.md](docs/architecture.md)：技术架构——目录结构、约定、渲染与性能策略、测试与扩展方法。
- [docs/progress.md](docs/progress.md)：开发进度、已知问题与调试方法。
