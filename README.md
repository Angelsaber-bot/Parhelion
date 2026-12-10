# Parhelion · 幻日

TypeScript + Three.js 网页游戏，包含 World 开放世界探索、Arena 第一人称竞技，以及统一网站 Site。

## 启动

环境：Node.js 22.22.2+（或 24.15.0+）、npm、Python 3（仅部分制作/维护工具需要）。两个游戏独立管理依赖，Site 无独立安装步骤。

已有本机构建时，在根目录执行 `npm start`，打开 <http://127.0.0.1:4173/>；也可双击 `Start Parhelion.command`，用 `Stop Parhelion.command` 停止。

开发时在根目录执行：

```sh
npm run dev:world   # World，默认端口 5173
npm run dev:arena   # Arena，默认端口 5174
```

需要独立联机服务时：`npm run server --prefix arena-game`。

首次准备依赖使用 `npm run setup`；需要更新整站构建时使用 `npm run build`，输出 `site/dist/`。这些操作需按任务范围主动执行，本次工程整理未安装依赖、构建或发布。

## 代码从哪里找

| 目录 | 职责 |
|---|---|
| [world/](world/) | World 客户端、地图制作与验证 |
| [arena-game/](arena-game/) | Arena 客户端、共享规则、AI、联机服务与测试 |
| [site/](site/) | 首页、整站打包、本机启动与站点测试 |
| [shared-client/](shared-client/) | 两个游戏共用的语言、设置与渲染辅助 |
| [arena/](arena/)、[arena-maps/](arena-maps/) | 竞技场地图源文件、导出资源与制作工具 |
| [assets/](assets/) | 角色、武器与敌人资产 |
| [tools/](tools/) | 项目维护与性能工具 |
| [docs/](docs/) | 设计、维护、发布说明与历史验收证据 |

先读 [ARCHITECTURE.md](ARCHITECTURE.md) 了解入口、模块关系和数据流，再读 [DEVELOPMENT.md](DEVELOPMENT.md) 了解开发与检查方法。用 `Parhelion.code-workspace` 打开项目可隐藏缓存和依赖目录。

玩法、区域清单和既有发布说明完整保留在 [项目详细说明](docs/PROJECT_OVERVIEW.md)；各模式详见 [World](world/README.md) 和 [Arena](arena-game/README.md)。

## 资产交接

桌面交付目录为 `~/Desktop/Parhelion-Assets/`。按角色、武器或地图查找文件后，可用索引中的仓库路径和 SHA-256 确认编辑位置。[逐文件索引](ASSET_INDEX.md) · [母版与目录](PROJECT_STRUCTURE.md) · [恢复与发布](REBUILD.md)
