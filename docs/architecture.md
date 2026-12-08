# NEON BAY 技术架构

面向维护者的实现说明：技术栈、代码结构、关键约定、渲染与性能策略、仿真系统、测试方式与扩展方法。玩法目标见 [design.md](design.md)，实现到哪一步见 [progress.md](progress.md)。

## 技术栈

| 项 | 选择 | 理由 |
|----|------|------|
| 语言 | TypeScript（strict） | 类型检查是最便宜的回归验证；类型即接口文档 |
| 渲染 | Three.js 的 WebGLRenderer | 成熟稳定，生态与资料充足 |
| 构建 | Vite + `vite-plugin-singlefile` | 开发服务器快；产物是单个 HTML，双击即玩 |
| 单元测试 | Vitest | 直接运行 TypeScript，不需要浏览器 |
| 端到端冒烟 | `playwright-core` 驱动本机的 Chrome / Edge | 不下载浏览器；能截图、收集控制台错误 |
| 物理、AI、音频 | 自行实现 | 街机式手感、确定性与零素材比通用引擎更合适 |

没有任何二进制素材：贴图用 Canvas 2D 程序化绘制（`src/render/textures.ts`），几何体用代码拼装（`GeoBatch`），音效用 Web Audio 合成。

## 方案比较

- **原生引擎（Unity / Unreal / Godot）**：画面上限最高，但需要安装编辑器与导出模板，仓库体积大，迭代一圈的周期长。放弃。
- **Three.js + 通用物理引擎（Rapier / cannon-es）**：刚体稳定，但 GTA 式街机驾驶手感仍要自己写车辆模型，WASM 资源与单文件构建互相别扭。放弃。
- **Three.js + 自写街机物理与 AI（采用）**：物理模型简单可控，所有逻辑模块不依赖 WebGL，可以在 Node 中做单元测试；渲染完全按合批需求设计，适合核显。

## 目录结构

```
src/
  main.ts          入口：创建 Game；地址带 ?debug 时安装调试接口
  Game.ts          总装：拥有各系统与视图，驱动主循环，管理游戏状态
  World.ts         运行时世界：角色与载具的容器，移动与碰撞、伤害与犯罪归属、爆炸、落水、拾取物、特效事件
  save.ts          localStorage 里的存档与设置
  debug.ts         调试接口 window.__neonbay
  styles.css       画布与界面容器的全局样式
  core/            math（角度、与帧率无关的指数平滑）、Rng（带种子的随机数）、Emitter（事件总线）、Input（键鼠与指针锁定）
  world/           城市数据：constants、layout、RoadNetwork、PedGraph、ground、Collision、types、Build、CityGenerator、
                   blocks、buildings、landmarks、specials、streets、palettes
  entities/        Actor（角色状态与绕障）、Vehicle（街机式车辆物理、载具间碰撞）
  systems/         PlayerSystem、TrafficSystem（车流、停放车辆、行人、帮派成员）、PoliceSystem（通缉、警察与增援）、
                   MissionSystem、Activities（武器店、喷漆店、安全屋、出租车、暴走挑战、特技坡道）、DayNight
  render/          Renderer、Bloom、CityView、ShapeView、GroundView、PropView、VehicleView、HelicopterView、CharacterView、
                   CameraRig、Effects、Sky、Water、materials、textures、GeoBatch
  ui/              HUD：DOM 的文字与菜单，Canvas 2D 的雷达与全图；strings：界面文字的中英文词典
  audio/           AudioSystem（Web Audio 合成音效与持续发声体）、Radio（车内电台：三套程序化音乐的音序与播放器）
  data/            gameplay（车型、武器、着装配色的数值表）、signs（招牌文字表）
tests/             Vitest 单元测试
tools/             smoke.mjs（冒烟测试）、scenarios.js（在页面里运行的场景库）、screenshots.mjs（展示截图）、fakePointerLock.js
docs/              设计、架构与进度
```

依赖方向：`world` 不依赖 three；`entities` 与 `systems` 只用到 three 的数学类与颜色，不碰 DOM 与 WebGL，所以能在 Node 里做单元测试。`render`、`ui`、`audio` 只读取仿真状态、消费世界产出的特效事件（`World.fx`），不反向修改玩法。

## 关键约定

- 单位是米、米/秒；Y 轴向上；北为 −Z，东为 +X。
- 朝向角 `yaw`：前方向量 `(−sin yaw, 0, −cos yaw)`，右方向量 `(cos yaw, 0, −sin yaw)`。模型正面朝向自身局部 −Z，因此 `yaw` 可直接作为 `Object3D.rotation.y`。
- 主循环使用可变步长（`requestAnimationFrame`），单帧上限 1/20 秒；所有平滑都写成与步长无关的指数形式（`damp`、`dampAngle`，即 `1 − exp(−k·dt)`），保证不同刷新率下手感一致。
- 所有程序化内容都来自带种子的随机数（`Rng`），同一个 `seed` 生成同一座城市。这是存档与测试能够成立的前提。
- 几何基准点：`Build` 里的形状以 `(x, y, z)` 为基准点，`y` 是底面高度；楼体（`BuildingBox`）的 `(x, z)` 是底面中心；`PRIM` 里的单位图元底面在 `y = 0`，x、z 在 ±0.5 之间。
- 注释以中文为主、术语保留英文，只写代码本身表达不了的约束与理由。

## 城市数据

`generateCity(seed)` 确定性地生成 `CityData`：

- **路网 `RoadNetwork`**：节点是路口，边是路段（街道或大桥）。珊瑚湾内、公园与港区堆场内部的节点被移除，从而自然形成 T 字路口与超级街区。提供信号灯相位、吸附到最近道路（`snapToRoad`）与 A* 寻路。
- **车道**：每条有向路段有两条车道，离道路中心线 1.75 m 与 5.25 m；靠右行驶。AI 车辆沿「车道折线 + 路口处的二次贝塞尔圆角」前进。
- **人行道网络 `PedGraph`**：节点是路口四个角上的人行道中线交点，边是沿街区一侧的人行道（`side`）、跨路的斑马线（`cross`）与公园小径、栈桥等附加路径（`path`）。斑马线只在被穿过的那条车流停下时才放行（`canWalk`）。
- **街区**：`layout.ts` 的 `blockKindOf` 决定每个街区是哪种类型（`BlockKind`），`blocks.ts` 的 `buildBlock` 按类型分派给各个建造函数，`buildings.ts` 提供与街区类型无关的通用构件；`specials.ts` 负责有固定用途的街区（市政厅、银行、医院、警局、安全屋、修车厂、商店、俱乐部、仓库、帮派地盘）。`landmarks.ts` 建造公园、港区堆场、跨湾大桥、栈桥、沙滩、游艇码头、灯塔、货轮与龙门吊等大型场景，`streets.ts` 沿道路布置路灯、行道树、消防栓等设施与信号灯头。
- **地面查询**：`groundHeight(x, z)` 与 `surfaceAt(x, z)` 由布局解析计算（`ground.ts`），不做查找表：车行道 0，人行道与街区 0.15，桥面沿引桥坡道升高，特技坡道线性抬升，水面返回 `NaN`。
- **静态碰撞 `CollisionWorld`**：轴对齐包围盒（AABB）列表 + 均匀网格 broad-phase，带 `building` / `wall` / `railing` / `prop` 标签；提供圆形推出、矩形重叠与射线求交。载具等有朝向的物体用自己的 OBB 对这些盒子做分离轴测试。

## 渲染与性能策略

目标硬件是 Intel UHD 级核显。实测一帧约 100 个 draw call、不到 40 万个三角形，显卡与主线程各约 10 ms（数字与测试方法见 [progress.md](progress.md)）。

调优的原则来自实测：这台核显上主线程每个 draw call 约 50 µs，每 100 万个三角形显卡约 8 ms。减少 draw call 的收益远大于减少三角形，所以合批优先，其次才是剔除和降低几何量。

- **几何合批 `GeoBatch`**：把大量小图元（`PRIM` 里的单位盒子、圆柱、二十面体球等）各自变换、着色后合并成一个大 `BufferGeometry`，颜色写进顶点色。静态城市全靠它压成十几个 draw call。`addQuad` 会把绕向与期望法线相反的四边形的顶点顺序翻过来，法线跟着取反：地面上铺的矩形都是这种情况，法线不取反的话整片地面背光。
- **建筑立面**（`ShapeView.buildBuildings`）：全城楼体合成一个网格。材质 `createFacadeMaterial` 用 `onBeforeCompile` 往 `MeshLambertMaterial` 里注入着色器，按楼体在自身盒子里的局部坐标算窗格，窗灯亮度由共享的 `uNight` 控制。
- **其余静态形状**（`ShapeView.buildShapes`）：按材质合并；某种材质的三角形超过 3 万个时再按 324 m（4 × 4 个街区）的格子分块，视锥外或阴影贴图覆盖不到的块可以整块不画。块不能再小：每多一个 draw call，主线程就多花约 50 µs，远大于省下的那点三角形。
- **地面**（`GroundView`）：道路、路口、人行道、路缘、桥面、沙滩合并成不到十个网格；贴图坐标取自世界坐标，相邻面片的贴图自然连续。
- **道具**（`PropView`）：路灯、树、棕榈、消防栓、垃圾桶、邮筒、护柱、遮阳伞各占一两个 `InstancedMesh`。实例不是全画：每帧按镜头位置筛选，只把要画的实例紧凑地写进实例缓冲，靠实例数量控制实际画多少。高大的道具（树、棕榈、路灯）分两层：近处一圈（160 m）用精细模型并投影，远处（至 400–440 m）换成低模、不投影，且只保留镜头前方的；小件东西只在 110–200 m 内画一层。路灯的发光灯头（650 m 内）与地面光斑（170 m 内）是与灯杆一一对应的两组实例。
- **载具**（`VehicleView`）：每种车型两个 `InstancedMesh`——不透明部分合在一个网格里，半透明玻璃单独一个；模型由 `buildModel` 用 `GeoBatch` 拼出。车漆经顶点属性 `aPaint` × 每个实例的颜色传入；车灯、刹车灯、警灯的亮灭由每个实例的 `aLights` 与每个顶点的 `aLamp` 在着色器里决定。全部车轮合为一个实例网格；夜里车灯在路面上铺一圈加贴的光斑。每种车型的实例容量见 `CAPACITY`，超出的车不会被绘制。
- **角色**（`CharacterView`）：所有角色共用一个单位盒子的 `InstancedMesh`，身体的 11 个关节与手持武器各占一个实例。步态、逃跑、举枪、坐姿、倒地由状态与动画相位逐帧在 CPU 上算出（程序化骨骼动画），不依赖动画资源。
- **光源**：数量在运行期间固定——1 个主方向光（带阴影，跟随玩家，白天是太阳、夜里是月亮）、1 个半球光、2 个聚光灯（玩家车灯）、1 个聚光灯（直升机探照灯，跟着通缉 4 星出动的直升机）、1 个点光源（枪口火光与爆炸的闪光）。运行中只改强度不增删，着色器不会因为光源变化而重新编译。
- **后期处理**（`Renderer` + `Bloom`）：`EffectComposer` 上三个 pass。`RenderPass` 把场景画进 HalfFloat 缓冲区 → `BloomPass` 只用 1/4 与 1/8 两级分辨率（共 6 个小尺寸通道）提出高光并模糊 → `BloomOutputPass` 把两级辉光叠加进线性画面，然后做 tone mapping 与 sRGB 转换，可选 FXAA。场景材质画进缓冲区时不做 tone mapping，这些都在最后一步完成。
- **画质档位**（`QUALITY_PRESETS`）：低（不出 bloom，直接画到画布，阴影贴图 1024）、中（bloom + FXAA，阴影 2048，自适应分辨率）、高（bloom + 4× MSAA，阴影 4096）。`Game` 目前固定用中档。
- **自适应分辨率**：按实测帧时间升降渲染分辨率，下限是 0.6 倍像素比。只统计游玩中的帧——菜单打开着、标签页在后台时的帧说明不了游戏画不画得动。每 2.5 秒检查一次：跑满刷新率的帧占八成以上就升 0.1；慢帧比快帧还多才降 0.1。只看平均帧时间不行：60 Hz 屏幕上显卡再快，帧时间也降不到 16.7 ms 以下，降过的分辨率就永远升不回来。刚升上去又画不动会记住这个上界，半分钟内不再往上试。
- **着色器预编译**：Three.js 的着色器程序到第一次使用时才真正等显卡驱动编译完，所以场景组装完成后 `Renderer.precompile()` 把所有材质（包括只在夜里才出现的对象）的程序提前编译并逐个等它编完，把等待留在加载阶段。着色器程序按「画到哪里」分成不同的版本，所以预编译时要先绑上后期处理链的缓冲区；切换画质档位同样需要重新编译全部程序。
- **夜间照明**：路灯光斑与 AI 车辆的车灯是贴地的加贴面片（additive decal），窗灯、霓虹、车灯的亮度由共享的 `uNight` 控制；只有玩家车辆的车灯与直升机的探照灯是真实的聚光灯。
- **材质开销**：哑光表面用 `MeshLambertMaterial`，车窗玻璃用 `MeshPhongMaterial`，招牌、灯头、光斑用 `MeshBasicMaterial`，天空、海面、粒子、信号灯、载具车灯用轻量的自定义着色器。昼夜与天空颜色通过一组共享的 uniform（`NightUniforms`）进入各材质，`DayNight` 每帧只更新这一处。

## 仿真系统

| 模块 | 职责 |
|------|------|
| `World` | 仿真各方共用的上下文：角色与载具的增删、角色移动与碰撞、伤害与犯罪归属（`crime` 累积热度）、载具损毁与爆炸、落水、拾取物；每帧产出特效事件 `fx`，渲染与音频消费后清空 |
| `PlayerSystem` | 步行、瞄准射击（`fireHitscan`）、近战、上下车与抢车、武器与弹药、金钱、统计 |
| `TrafficSystem` | 民用车辆的生成与回收、车道跟随（`followLane`）、路口选择（`chooseNext`）、信号灯与跟车；路边停放的车；行人与帮派成员的游走、过街、逃跑 |
| `PoliceSystem` | 热度与星级、出动的警车与步警（`RESPONSE`）、警车寻路与追撞、步战与逮捕、视线判定与消星；星级升高后的增援——3 星在前方直路设路障（由远及近挑一个附近没有车的落点）、4 星出动直升机（在上空盘旋，探照灯照着玩家）、5 星开来特警防暴车（不占警车的名额；卸完人、被打爆或收队之后隔 `SWAT_COOLDOWN` 再来一辆） |
| `MissionSystem` | 用生成器协程写成的线性任务链（`createMissions`）：目标阶段、计时、失败与重试、对白、奖励 |
| `Activities` | 武器店、喷漆店、安全屋的界面与交互；随到随做的支线——坐上出租车按 E 接送乘客、帮派地盘上的限时暴走挑战、特技坡道的飞跃奖励（做过的记进存档） |
| `DayNight` | 推进游戏时间，把按时刻关键帧插值出的调色板分发给天空、海面、灯光、雾与材质 |
| `Vehicle` / `Actor` | 街机式车辆物理（`stepVehicle`）与载具间碰撞（`collideVehicles`）；角色的状态、外观与绕障（`steerPastObstacle`） |
| `AudioSystem` / `Radio` | 一次性音效与持续发声体（引擎、轮胎打滑、警笛、直升机旋翼），全部用 Web Audio 合成；车内电台的三套音乐（合成器浪潮、嘻哈、浩室）实时合成——音序是只看「第几台、第几个十六分音符」的纯函数，播放器按上下文时间向前排程 |

玩法系统之间不直接互相调用，只通过 `World` 与几个回调（`onCrime`、`onWasted`、`onBusted`、`onKill`、`onPickup`）交互，由 `Game` 接起来。

犯罪归属看的是「是不是玩家自己干的」。载具的碰撞只凭 `controller === 'player'` 分不出来：警车的追捕方式就是往玩家的车上撞，而且车辆低速时阻力很小，被顶一下要滑出去很远。所以每辆车记一份「靠自己挣来的速度」（`Vehicle.earned`，沿车头方向的纵向速度）：油门和倒挡加得上，阻力让它按比例变小，撞墙、被撞得弹回来按比例减，被别的车顶快了不增加。两车相撞时只有这份速度里冲向对方的分量超过 2 米/秒（`earnedToward`）才算这辆车的司机撞的，压到人同理（`driverAtFault`）；不算的话既不加热度，也不给对方记上「被玩家打过」（不然那辆车之后起火爆炸会算成玩家干的）。警车判断「玩家是不是在开车」看的也是它：没在开（停着，或者只是被顶得在滑）时警车按剩余距离收油，停在近处下车，而不是继续追撞——不然停着的车会被一路顶出城。

游戏状态（`Game.mode`）：标题 → 游玩 ⇄ 暂停 / 地图 / 帮助 / 商店（标题与暂停菜单都能进设置）；游玩中被浪费或被捕进入慢动作，片刻后淡出到黑场并重生。标题画面下街道照常运转，镜头环绕市中心。车内电台只在「游玩中且坐在车里」时响：`Game.draw()` 每帧把台号（`radioStation`，`null` 是关）交给 `AudioSystem.setRadio`，所以暂停、看地图、下车、回到标题都自动停；电台开着时引擎声压到 45%。离开游玩状态的那一下（`Game.setMode`）也会直接把电台停掉，标签页不可见时再挂起音频上下文：后台没有画面刷新，等不到「每帧设台号」这一步，电台是按自己的定时器往前排的，不停就会一直在后台响。

## 界面

文字与菜单用 DOM + CSS（`src/ui/HUD.ts` 里是一段写死的 HTML 与 CSS）；雷达与全图用 Canvas 2D。全城底图在 `HUD.buildMap` 里一次性画到离屏画布，每帧只做旋转裁剪与标记绘制。新局从黑场淡入：`HUD.cutToBlack()` 直接切到黑场，隔两帧再 `fade(0)`，把开局头一两帧的卡顿藏在黑场后面。

界面有中英文两套（设置里并排的两项，各写语言自己的名字，记在浏览器里）。游戏交给界面的文字一律是中文，写进界面前过一遍 `tr()`（`src/ui/strings.ts`）：中文模式原样返回，英文模式按词典换成英文。词典分名词（`TERMS`）、整句（`SENTENCES`）与带参数的句子（`TEMPLATES`，参数位置写成 `${}`）三张。**源码里每一句玩家看得到的中文都要在词典里有对应**，`tests/strings.test.ts` 扫描 `src/` 检查，漏了测试就不过。样式表与着色器源码在源码里也是字符串字面量，同样会被扫描，里面不要写中文注释（几段着色器源码在测试里按文件豁免了）；语言选项上的「简体中文」在两种语言下都显示原文，记在测试的 `NATIVE_NAME` 里。

## 测试

| 命令 | 做什么 |
|------|--------|
| `npm run typecheck` | TypeScript 全量类型检查 |
| `npm test` | Vitest 单元测试：城市生成（确定性、内容量、建筑不压路、地点可达）、地面高度、数学工具、随机数、静态碰撞、路网（连通性、A*、信号灯）、人行道网络、警察系统（路障落点的选取与避让；在 Node 里只带警察系统跑一场追捕——警车对步行的与坐在停着的车里的玩家怎么开、五星时特警防暴车的出动与轮换）、撞车与压到人的犯罪归属、界面文字的英文覆盖、电台（音序与离线渲染后的峰值和响度） |
| `npm run smoke` | 在开发服务器上跑端到端冒烟 |
| `npm run smoke:dist` | 对 `dist/index.html` 跑冒烟（经本地 HTTP 服务打开） |
| `npm run smoke:file` | 对 `dist/index.html` 跑冒烟（`file://` 直接打开，等同于双击文件） |
| `npm run shots` | 摆好固定的场景截展示图（不是测试），产出在 `smoke-out/shot-*.jpg` |

`tools/smoke.mjs` 用 `playwright-core` 驱动本机 Chrome（没有就用 Edge）打开页面，执行 `tools/scenarios.js` 里的 17 个场景（开局、步行、射击、警察、任务链、支线活动、设置与路径点、英文界面、车内电台、通缉升级后的增援、重生、武器店与喷漆店与安全屋、菜单与存读档、抢车、载具损毁、街道、仿真耗时），再用真实的动画帧实测四组画面的帧率。任何一条断言失败、页面抛出未捕获异常、`console.error` 或 HTTP ≥ 400 都以退出码 1 结束。

场景里凡是「等某件事发生」的等待都要留出余量，并且盯住的是行为而不是某一次抽样的结果。冒烟里出现过的几类偶发失败都不是渲染或时序问题，而是脚本把游戏里合法的变化当成了失败，或者反过来把真 bug 当成了噪声：让玩家停着挨打时要连车一起修，不然车被撞坏、玩家被浪费，后面的断言全都落空；玩家被浪费或被捕时仿真进入慢动作，同样帧数推进的仿真时间只有三分之一；上一辆特警车刚卸完人就来了下一辆时，「`swatVan` 变成空」的那一瞬间可能根本采样不到，要改成盯住「头一辆车从头到尾没被换过」。

常用参数：`--headed`（显示窗口，并要求实测帧率不低于 28）、`--shots`（截图到 `smoke-out/`）、`--only <场景> --repeat N`（反复跑一个场景，用来追偶发失败）。

写脚本与排查时要注意：

- **不要在冒烟测试运行时修改源码**：开发服务器会热更新，测到的是半截代码。
- **自动化必须注入 `tools/fakePointerLock.js`**（`context.addInitScript(fakePointerLock)`）：开新游戏会申请指针锁定 (pointer lock)，Windows 上的无头 Chrome 用真锁定时会把桌面上真实的鼠标限制在页面矩形里。
- **开局的黑场**只随真实的动画帧淡出，`run()`、`step()` 推不动它。冒烟脚本注入了 `#fade { transition: none }`，黑场在下一帧直接消失；自己写脚本截图时要么照做，要么等两帧以上。
- 无头窗口里 `requestAnimationFrame` 的帧率受合成器调度影响，只作参考；有头窗口在被别的窗口遮挡时同样会被节流。
- 调试接口的完整用法见 [progress.md](progress.md) 的「调试方法」。

## 扩展方法

- **新车型**：`src/data/gameplay.ts` 的 `VehicleType`、`VEHICLES` 里加规格，`TRAFFIC_MIX` 里加出现比例；`VehicleView.ts` 的 `buildModel` 里加外观，`CAPACITY` 里加实例容量。
- **新武器**：`src/data/gameplay.ts` 的 `WeaponId`、`WEAPONS`；`CharacterView.ts` 的 `GUN_SIZE` 里加手持模型的尺寸。
- **新任务**：`MissionSystem.ts` 的 `createMissions` 里加一段生成器协程，等待「到达、上车、送到、消灭、摆脱通缉」等条件成立。
- **新街区类型**：`world/types.ts` 的 `BlockKind` → `layout.ts` 的 `KIND_OF_DISTRICT` 与 `blockKindOf` → `blocks.ts` 的 `buildBlock` 里加分派与建造函数（通用构件在 `buildings.ts`）。有固定用途的地点在 `specials.ts`。
- **新道具**：`world/types.ts` 的 `PropType` → `streets.ts` 或 `landmarks.ts` 里生成 → `PropView.ts` 的 `MODEL`（模型）与 `RANGE`（可见范围）。
- **新招牌文字**：`src/data/signs.ts`。下标就是身份，只追加、不插入。
- **新电台**：`src/audio/Radio.ts` 的 `RADIO_STATIONS` 里加一项（台名、曲风、速度、调性），照 `synthwave` / `hiphop` / `house` 写一个按小节给出音符的函数并在 `barEvents` 里分派，音色加进 `PATCHES`。
- **新的界面文字**：游戏交给界面的文字一律写中文，再到 `src/ui/strings.ts` 的三张词典里加英文；漏了 `npm test` 会报出是哪一句。
- **调数值**：车辆与武器的手感在 `src/data/gameplay.ts`；街上的车流与行人数在 `TrafficSystem.ts` 顶部的常量；警力配置在 `PoliceSystem.ts` 的 `RESPONSE`；画质在 `Renderer.ts` 的 `QUALITY_PRESETS`；音频音量在 `AudioSystem.ts`。

## 构建

`npm install && npm run dev` 启动开发服务器；`npm run build` 先做类型检查再产出单文件 `dist/index.html`（约 870 kB，gzip 后约 250 kB），不需要服务器，双击即可打开。存档依赖 localStorage，`file://` 下 Chrome / Edge 可以正常使用，由 `npm run smoke:file` 验证。
