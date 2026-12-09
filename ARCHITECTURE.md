# Parhelion 架构

## 整体边界与入口

```text
Parhelion/
├── world/                  World 模式
│   ├── index.html          浏览器入口 → src/main.ts
│   ├── src/                按功能组织的运行代码（见下表）
│   ├── tools/              地图、角色、分流资源制作
│   ├── assets/             构建时导入的资源
│   ├── public/assets/      运行时地图与导出资源
│   └── validation/         测试、审查脚本、夹具与历史证据
├── arena-game/             Arena 模式
│   ├── src/                浏览器入口 main.ts → game.ts
│   ├── shared/             客户端与服务端共用的无渲染规则
│   ├── server/             Colyseus 本机服务入口 index.ts
│   ├── worker/             Cloudflare 服务入口 index.ts
│   ├── scripts/            构建、训练调度与 evaluation/ 评估
│   ├── tools/              Python 训练器、资源与浏览器审查工具
│   ├── public/             浏览器直接访问的资源与手部识别 Worker
│   └── test/               Vitest / Node / Python 测试与夹具
├── site/
│   ├── web/                首页与站点静态内容
│   ├── scripts/            build.mjs 构建；launch.mjs 启动
│   └── test/               站点与发布包验证
├── shared-client/          i18n/、settings/、rendering/
├── arena/                  ASTER 原始场景、runtime/ 导出与 source/ 制作
├── arena-maps/             按地图划分的 source/、assets/、runtime/、validation/
├── assets/                 characters/、enemies/、weapons/
├── tools/                  maintenance/ 工程维护；perf/ 性能测量
├── docs/                   按领域分类的设计与历史记录
├── .github/workflows/      既有 CI、训练与发布入口
├── package.json            根级命令入口
└── *.command               既有 macOS 启停、同步和发布入口
```

顶层目录和启动脚本是现有工具与部署的路径契约，保持原位置。源码、资源、工具、配置和验证各有入口；历史证据与夹具保留原路径，不把它们当作运行时代码。

## World：按功能查找

`world/src/main.ts` 负责启动和各系统接线，保留其生命周期与执行顺序。

| 目录 | 责任与典型入口 |
|---|---|
| `core/` | 基础类型、地图读取、存档、启动故障处理 |
| `map/` | 区域布局、地形、地图、流式加载；`regions.ts`、`regionAssets.ts` |
| `rendering/` | Three.js 模型、材质、特效、光影、画质与裁剪 |
| `audio/` | `worldAudio.ts` 音频合成与播放 |
| `player/` | 玩家移动、碰撞支撑、瞄准、输入驱动的动作；`player.ts` |
| `combat/` | 伤害、敌人 AI、Boss、战技、战斗表现；`combat.ts`、`combatView.ts` |
| `characters/`、`companions/` | 角色资产与动作、从者契约、导航、跟随与骑乘 |
| `weapons/`、`cinematics/` | 装备与武器外观；终结技舞台、演出与镜头 |
| `story/`、`exploration/` | 主支线状态、遭遇、导航；机关、委托与探索挑战 |
| `environment/`、`settlements/` | 各地场景设施、美术、建筑、居民与聚落 |
| `ui/`、`coop/` | HUD 与面板；合作会话、协议、伙伴与标记 |

World 的物理支撑分布在 `player/player.ts`、`player/*TerrainSupport.ts` 和 `map/` 地形查询中；输入设置位于 `shared-client/settings/`，输入处理接线在 `main.ts`。这些系统已有功能边界，不为目录形式强行抽取主循环。

## Arena：浏览器与共享模拟

| 路径 | 职责 |
|---|---|
| `src/main.ts`、`src/game.ts` | 浏览器启动与对局生命周期 |
| `src/input/` | 键鼠、手势瞄准、四指识别与手部追踪 |
| `src/player/` | 本地预测、瞄准、角色动作与手感 |
| `src/rendering/`、`src/audio/` | 场景、相机、材质、战斗效果；声音 |
| `src/weapons/`、`src/cosmetics/` | 枪械与近战模型、换弹、皮肤与收藏外观 |
| `src/ui/`、`src/network/` | 大厅、HUD、结果；连接、会话、输入队列与快照插值 |
| `shared/sim.ts`、`shared/match.ts`、`shared/room.ts` | 确定性输入推进、对局与房间规则 |
| `shared/content.ts`、`shared/manifest.ts` | 内容目录和兼容性清单 |
| `shared/protocol.ts`、`shared/peerInvite.ts` | 网络消息、规则版本与邀请协议 |
| `shared/physics/` | `map.ts` 碰撞与射线；`nav.ts` 导航 |
| `shared/maps/` | 地图注册与训练场构造 |
| `shared/combat/` | 命中、投掷物、后坐力、战斗观测与武器统计 |
| `shared/characters/` | 英雄、状态与签名外观目录 |
| `shared/ai/` | Bot 观测、移动、决策、策略解析与推理 |
| `shared/training/` | 训练数据、演示视图、模仿数据与评估报告协议 |

`shared/` 不依赖 Three.js，服务端、客户端预测和训练环境复用同一套规则。`content.ts` 等根级文件是跨系统基础接口，保留在共享目录入口。

## AI：推理、训练、评估与权重

- 推理：`arena-game/shared/ai/`，从观测到动作；`releasedBotPolicy.ts` 负责发布策略接入。
- 训练：`arena-game/scripts/` 中的训练、自博弈调度和 `scripts/arena-rl/` 环境；`arena-game/tools/` 中的 Python 训练器。训练数据协议在 `shared/training/`。
- 评估：正式评估器在 `scripts/evaluation/`；审计工具在 `scripts/arena-rl/*audit*`，历史结果在 `docs/arena/`。详见 [脚本索引](arena-game/scripts/README.md)。
- 权重：发布 JSON 仍固定在 `arena-game/shared/`，包括 `directPolicy.json`、`directPolicyV5.json`、`botTacticsModel.json`、`fragAim.json`；另有 `tools/checkpoints/`、`docs/arena/checkpoints/` 检查点。权重是只读资产，路径受 CI 和发布流程引用，本次未移动或修改。
- 手势模型：`arena-game/public/gesture-model/`，与对战 Bot 策略分开，由已有准备脚本管理。

## 模块关系与数据流

```text
地图/角色制作工具 → 导出 GLB / 布局 JSON → 游戏资源加载器
                                                ↓
shared-client 设置/语言 → 用户输入 → World 系统 / Arena 共享模拟
                                                ↓
                           状态与事件 → 场景渲染 / 音频 / UI

Arena 输入 → network 会话 → server / worker → shared 对局推进
                                      ↓
                           快照 → 客户端插值与本地预测

训练调度 → 共享模拟环境 → 轨迹与评估 → 发布权重 → AI 推理 → 模拟输入

site/scripts/build.mjs → 两个游戏既有 build → site/dist/public/{arena,world}
                      → 首页与导航 + 本机联机服务包
site/scripts/launch.mjs → 本机构建站点与所需联机服务
```

World 存档属于客户端进度系统，Arena 房间状态由当前会话的权威模拟维护；共享客户端层只提供浏览器通用能力，不承担游戏规则。Site 负责组装和启动，不实现游戏玩法。

进一步阅读：[开发维护](DEVELOPMENT.md)、[功能展示导览](docs/PROJECT_GUIDE.md)、[路径迁移清单](docs/maintenance/path-migrations.json)。
