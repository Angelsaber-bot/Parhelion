# Parhelion · 幻日

动漫风 3D 网页射击游戏（Alpha）：**Arena 竞技场**（第一人称对战）和 **World 世界**（第三人称开放探索）。

公网：https://parhelion-game.pages.dev · 联机服务器：Cloudflare Worker `parhelion-arena`

## 展示与代码导览

- **现场试玩**：双击根目录 `Start Parhelion.command`，在浏览器打开 `http://127.0.0.1:4173/`。
- **展示代码**：用 VS Code 打开 `Parhelion.code-workspace`，依赖、构建产物和本机备份会自动隐藏。
- **讲解顺序与文件位置**：见 [项目展示与代码导览](../docs/PROJECT_GUIDE.md)，包含地图生成、区域连接、角色、战斗和联机的关键文件。
- **统一开发命令**：根目录 `npm run setup` 安装依赖，`npm run build` 构建整站，`npm start` 启动，`npm run verify` 构建并测试。

## 目录

| 分类 | 目录 | 内容 |
|---|---|---|
| 游戏 | `arena-game/` | Arena 运行时：Three.js 客户端、Colyseus / Worker 服务器、共享确定性规则、Bot、测试 |
| | `world/` | World：九宫格连续大陆，含幻日谷、主角城镇与七个幻史域 |
| | `shared-client/` | 两边共用的中英文本、按键与灵敏度设置 |
| 地图 | `arena/` | 第 1 章 ASTER 研究站（Blender 流程） |
| | `arena-maps/` | 第 2–5 章：`camlann/`、`blackflag/`、`frostcourt/`、`sakura/`；`aster/` 是 ASTER 美化层，`_lib/` 是共享 GLB 工具 |
| 资源 | `assets/` | 武器（5 枪 + 3 近战）与角色模型 |
| 网站 | `site/` | 首页（`web/`）、整站构建与本机启动服务（`scripts/`）、测试（`test/`） |
| 文档 | `docs/` | `arena/`、`world/`、`characters/`、`combat/`、`release/` 分类说明；其余子目录是验收截图与数据 |

## 竞技场地图

| 章 | 地图 | 主题 |
|---|---|---|
| 1 | ASTER 研究站 | 极光研究站 · 长廊高台 |
| 2 | CAM LANN 誓约荒原 | 亚瑟王 · 石垒废墟 |
| 3 | BLACKFLAG 黑帆战舰 | 黑胡子 · 双舷甲板 |
| 4 | FROSTCOURT 永冬庭院 | 拿破仑 · 雪庭拱廊 |
| 5 | SAKURA 樱庭 | 黄昏神社 · 经典三路 |

## 世界

| 区域 | 年代 | 入口 |
|---|---|---|
| 幻日谷 | 2026 | `/world/` |
| 落日王国 | 537 | `/world/?region=britain` |
| 黑帆尽头 | 1718 | `/world/?region=blacksail` |
| 永冬之城 | 1812 | `/world/?region=winter` |
| 业火京都 | 1582 | `/world/?region=kyoto` |
| 秦帝国 | 幻史域 | `/world/?region=qin` |
| 古埃及 | 幻史域 | `/world/?region=egypt` |
| 奥尔良 | 幻史域 | `/world/?region=orleans` |
| 主角城镇 | 2026 | `/world/?region=home` |

当前九宫格：北排「奥尔良／古埃及／京都」，中排「秦／永冬／黑帆」，南排「落日王国／幻日谷／主角城镇」。主线规划从幻日谷出发，依次经过落日王国、黑帆、永冬、京都、秦、古埃及和奥尔良；新区环境开放不等于对应主线已经完成。

2026-11-10 最新内容：

- **主角城镇**：20 栋可进入建筑、两层主角家、八间客房的公馆、八条道路、Saber 入住与日常、四件镇务、垂钓和三靶练习、店铺服务与安全归家。见 [城镇说明](../docs/world/HOME_TOWN_20261110.md)。
- **秦帝国**：秦式材质、居民、升降台、守陵俑与军令机关，以及第四轮新增的地上陵园、地下铜车马／石铠甲／青铜水禽三座陪葬坑。见 [秦地进度](../docs/world/QIN_ENVIRONMENT_20261110.md)。
- **其余新区**：奥尔良已有街屋、居民与三项设施，城外有桥头堡、桥上磨坊、葡萄园、风车和围城营垒；古埃及已有太阳神殿与引光机关。区域从者、主线、Boss 及独立终局地图仍按 [大陆规划](../docs/world/WORLD_FRAMEWORK_20261109.md) 逐步扩展。

## World 玩法迭代

新增分章节主线与探索互动、敌人职责、近战连击/闪避、从者战技与终结技、安全据点旅行。
默认新增按键：B 近战、Z 闪避、Q 战技、X 终结技、N 据点旅行、P 返回主线指引；自定义绑定优先保留。
详见 [World 操作与玩法说明](../docs/world/WORLD_EXPANSION_GUIDE_20261030.md)。

## 新内容从哪里开始（当前源码）

- **World「伪晓回声」**：暂停菜单打开「主线续篇与归路纪事 · 故事进度」，主动追踪续篇；先在幻日谷与守频员岚交谈，完成接收机检修并领取原主线武器，再到旧收讯阵调查。旧存档无需重置，跨时层仍遵守原主线的召唤阵条件。
- **五处居民纪事**是可选内容，不必全部做完才能进入续篇。完成一处纪事的最终回报对话，才解锁对应「旅途涂装」；在 World 操作设置中选择，只改枪械与近战外观，不加数值。详见 [World 入门](../world/README.md) 与 [续篇说明](../docs/world/FALSE_DAWN_CAMPAIGN_20261031.md)。
- **Arena**：大厅选两把不同枪与一件近战，查看随模式/队伍变化的对局说明；1v2 中西·青为单人侧，东·橙为双人侧。Esc 暂停单机对局，但联机只打开菜单、服务器仍继续。详见 [Arena 玩法与运行](../arena-game/README.md)。

以上是原创同人游戏续写与当前源码功能说明，不代表官方剧情或已发布到公网。自动化状态/输入测试、离线几何图与真实 GPU/人工游玩证据分开记录；不据此承诺游玩时长或设备帧率。

## 构建与运行（Node 22+）

完整 World DOM 验证使用 Node 22.22.2+（22 LTS）或 24.15.0+（24 LTS）；GitHub Actions 跟随最新 Node 22。

```sh
npm ci --prefix arena-game
npm ci --prefix world
cd site && npm run build      # 构建 Arena + World + 首页 → site/dist
```

- 本机：双击 `Start Parhelion.command`（http://127.0.0.1:4173/），`Stop Parhelion.command` 停止。
- 常规发布：推送 main 后由 GitHub Actions 依次构建（含类型检查）、部署 Worker、联机冒烟检查和发布 Pages。Arena、World 与整站全量回归不再作为自动发布门槛，仍可通过下方测试命令手动运行。
- 手动公网发布：双击 `Deploy Website.command`（发布 `site/dist/public` 到 Cloudflare Pages `parhelion-game`）；联机服务器用 `Deploy Arena Server.command`。两者都需要本机已登录 wrangler。
- 测试：`npm test --prefix arena-game`、`npm test --prefix world`、`npm test --prefix site`。

部署细节与注意事项见 [发布交接](../docs/release/DEPLOYMENT_HANDOFF.md)。

### World gameplay polish

See [the latest World interaction, combat-readability and craft polish](../docs/world/WORLD_POLISH_20261030.md) for player-visible changes, offline model comparisons, validation evidence and remaining GPU/FPS limits. Existing saves are supported; a progress reset is not required.

See [companion combat/following and enemy-state repairs](../docs/world/COMPANION_RELIABILITY_20261030.md) for the next World reliability iteration and its validation limits.
