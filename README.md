# NEON BAY（霓虹湾）

GTA 风格的 3D 开放世界游戏，运行在浏览器中。玩家在一座虚构的海滨城市里自由活动：步行、抢车、驾驶、射击、接任务、被通缉、甩掉警察。

TypeScript + Three.js + Vite。所有模型、贴图、音效与音乐都由代码程序化生成，仓库不含二进制素材。

> **状态：开发中。** 城市的数据层与渲染层已完成并验证；玩法部分（角色、载具、AI、通缉、任务、界面、音频）尚未实现。进度、已知问题与调试方法见 [docs/progress.md](docs/progress.md)。

## 运行

需要 Node.js ≥ 22.12 和支持 WebGL 2 的桌面浏览器（Chrome / Edge），键鼠操作。

```
npm install
npm run dev
```

然后打开终端里打印的地址（默认 `http://localhost:5173`）。加上 `?debug` 会暴露 `window.__neonbay` 调试接口。

## 命令

| 命令 | 作用 |
|------|------|
| `npm run dev` | 启动开发服务器 |
| `npm run typecheck` | TypeScript 全量类型检查 |
| `npm test` | 运行单元测试（Vitest） |
| `npm run build` | 类型检查后构建，产出单文件 `dist/index.html`，不需要服务器即可打开 |
| `npm run smoke` | 端到端冒烟测试（脚本尚未编写） |

## 文档

- [docs/design.md](docs/design.md)：游戏设计——城市、系统、任务、操作。
- [docs/architecture.md](docs/architecture.md)：技术架构——目录结构、约定、性能策略、测试与扩展方法。
- [docs/progress.md](docs/progress.md)：开发进度、已知问题与调试方法。
