# NEON BAY（霓虹湾）

GTA 风格的 3D 开放世界游戏，运行在浏览器里。玩家在一座虚构的海滨城市中自由活动：步行、抢车、驾驶、射击、接任务、被通缉、甩掉警察。城市、车辆、人物、贴图、音效全部由代码程序化生成，仓库不含任何二进制素材。

TypeScript + Three.js + Vite，构建产物是一个单独的 HTML 文件。

> **状态：可以完整游玩。** 开局 → 5 个任务的任务链 → 通缉与逃脱 → 被浪费或被捕后重生 → 存档与读档，都有端到端测试覆盖。声音、手感与难度还需要人来检验；已知问题与设计目标之间的差距见 [docs/progress.md](docs/progress.md)。

## 内容

- 一座程序化生成的海滨城市：市中心、霓虹街区、公园、港区堆场、沙滩、栈桥与摩天轮、跨湾大桥，带完整的昼夜循环（夜里亮起路灯、车灯、窗灯与霓虹）。
- 步行（冲刺、跳跃、越肩瞄准）、5 种武器、9 种车型（都能抢），街机式驾驶手感。
- 街道生活：沿车道行驶并等红绿灯的车流、按信号灯过街的行人、听到枪声会四散逃跑的人群、能撞飞的街道设施。
- 通缉 1–5 星：步警贴身逮捕、警车沿路网追撞、甩开视线后消星、喷漆店消星；被浪费或被捕后在医院或警局外重生。
- 5 个任务组成的任务链，15 个隐藏包裹，武器店、喷漆店、安全屋存档。
- 雷达、全图、暂停菜单；音效全部由 Web Audio 合成。

## 画面

| | |
|---|---|
| ![标题画面](docs/screenshots/title.jpg) | ![白天的街道](docs/screenshots/day-street.jpg) |
| ![驾驶](docs/screenshots/drive-day.jpg) | ![日落时分的码头](docs/screenshots/sunset-beach.jpg) |
| ![夜里的霓虹街区](docs/screenshots/neon-night.jpg) | ![夜里的主干道](docs/screenshots/night-street.jpg) |
| ![夜间驾驶](docs/screenshots/drive-night.jpg) | |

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
| `E` | 互动（武器店、喷漆店、安全屋） |
| `H` | 喇叭 |
| `M` / `Tab` | 全图 |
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

冒烟测试需要本机装有 Chrome 或 Edge。其它参数（显示窗口、截图、反复跑单个场景）见 `tools/smoke.mjs` 开头的说明。

## 文档

- [docs/design.md](docs/design.md)：游戏设计——城市、系统、任务与操作的设计目标。
- [docs/architecture.md](docs/architecture.md)：技术架构——目录结构、约定、渲染与性能策略、测试与扩展方法。
- [docs/progress.md](docs/progress.md)：开发进度、已知问题与调试方法。
