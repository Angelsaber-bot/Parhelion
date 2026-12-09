# 开发与维护

先读 [架构](ARCHITECTURE.md) 确认模块归属。根目录 `package.json` 提供统一入口，World、Arena 各自保留 `package.json`、锁文件、TypeScript 和 Vite 配置；不合并依赖树。

## 开发入口

- `npm run dev:world` / `npm run dev:arena`：独立开发服务器。
- `npm run server --prefix arena-game`：本机联机服务。
- `npm start`：运行已有整站构建；`Start Parhelion.command` / `Stop Parhelion.command` 是 macOS 快捷入口。
- `npm run build`：按需更新完整站点；`npm run setup`：首次安装。仅在任务明确需要时执行。

已有安装和构建缺失时参考 [README](README.md)。默认不要在纯整理任务中触发依赖安装、资源生成、训练、部署或全量验证。根级 `test`、`verify`、`build` 仍保留既有语义。

## 文件与代码规范

- TypeScript 业务文件沿用 `lowerCamelCase.ts`；类沿用 `PascalCase`，服务端已有 `ArenaRoom.ts` 保留类名约定。工具与测试沿用 `kebab-case`、Python 工具沿用既有命名，不为形式批量更名历史入口。
- UTF-8、LF、文件末尾换行；TS/JS/JSON/CSS 两空格，Python 四空格；字符串优先单引号，JSON 使用双引号。以根 `.editorconfig` 和工作区设置为准。
- 新增 import 按 Node 内置、第三方、项目共享、当前功能模块分组；组内按模块路径排序，类型依赖优先使用 `import type`。已有值导入保持求值顺序，避免机械排序改变模块副作用；禁止自动移除副作用导入。
- 模块内部优先组织为类型、常量、状态、辅助函数、核心逻辑、导出接线；涉及初始化顺序或循环依赖时保留已有顺序。大型主循环只在边界明确且有专项验证时拆分。
- 以 120 列作为代码换行参考；长字面量、技术注释、着色器、生成数据不强制拆分。保留技术原因、坐标约定、资源生命周期和兼容性说明。
- 资源按用途放入 `assets/`、`public/` 或地图资产目录；源码不混入模型、训练结果或构建产物。测试与证据继续放在对应 `test/`、`validation/` 和 `docs/` 中。

## 格式化

```sh
npm run format:check
npm run format
```

维护工具复用本机 TypeScript JavaScript API 和原生格式化器，不联网、不安装依赖；优先检查项目安装，再尝试 macOS VS Code 自带 SDK。TypeScript 7 CLI 不再附带该 API，可通过 `PARHELION_TYPESCRIPT_API` 指向其他已安装的 TypeScript SDK。

工具只处理运行时 TS/JS 和 Site/维护脚本；安全位置换行后逐文件比较语法树，拒绝结构变化。直接被测试作为源码文本读取的文件、已知生成几何数据、依赖、缓存、权重和二进制不格式化。保留模板字符串、注释和模块执行顺序。源码文本检查输入由 `tools/maintenance/source-probes.mjs` 保守识别；新增动态源码探针时同步完善识别规则。

测试、训练脚本与历史验收工具不做全量格式重写，避免改变文本快照和历史证据。编辑这些文件时使用对应现有工具和同目录风格。

## 最小检查

```sh
npm run check:structure
npm run format:check
npm run typecheck --prefix world
npm run typecheck --prefix arena-game
```

结构检查验证迁移目标、源码语法、相对 import、迁移旧路径和文档链接；不执行游戏、测试用例、构建、训练或网络请求。类型检查仍使用项目自己的编译器。修改入口脚本时额外运行 `node --check 文件.mjs`、`bash -n 文件.command`；Python 用 `ast.parse` 做无输出文件的语法检查。

功能改动再按范围选择明确的测试文件，例如 `node --import tsx --test validation/指定文件.test.ts`（在 World 目录）或 `npm exec --prefix arena-game -- vitest run test/指定文件.test.ts`。不要把全量测试和完整 build 作为日常整理的默认步骤。

## 资产、AI 与发布

- 模型、贴图、地图、权重与检查点按资产管理；移动前检查加载 URL、制作脚本、CI 和文档引用。当前权重路径保持固定。
- 训练入口、正式评估器和发布权重分别见 [AI 目录](arena-game/shared/ai/README.md) 与 [脚本索引](arena-game/scripts/README.md)。禁止通过格式化处理权重 JSON。
- CI 和发布入口保留 `.github/workflows/` 与根 `.command`；具体操作见 [发布交接](docs/release/DEPLOYMENT_HANDOFF.md)。以当前任务明确授权的执行范围为准。
- 整理前已有的项目约定原文保留在 [既有约定](docs/maintenance/PROJECT_CONVENTIONS.md)。其默认三端同步条款受具体任务指令约束；本次未提交、推送或部署。

## 移动文件时

先记录未提交修改，再同步修正 import、资源 URL、源码读取测试、脚本内嵌代码、工作流和文档。使用 [迁移清单](docs/maintenance/path-migrations.json) 查找本次旧路径与新位置。新增迁移需更新清单和结构检查；历史报告中的旧路径只作当时证据，不视为现行入口。
