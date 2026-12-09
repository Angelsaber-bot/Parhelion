# Arena 脚本索引

脚本与 package.json、工作流保持原入口，避免改变训练续接、构建和发布路径。

| 用途 | 位置 |
|---|---|
| 构建与安装 | `build-local.mjs`、`build-map-review.mjs`、`local-install.mjs` |
| 手势资源准备 | `prepare-gesture-model.mjs` |
| 训练调度 | `local-training.mjs`、`neural-training.ts`、`train-*.ts`、`self-play-*.ts`、`self-play-cycle.py` |
| 模拟与审计 | `arena-rl/` 的环境、worker、路线及接触审计 |
| 正式评估 | `evaluation/`，由训练流程和相关测试共用 |
| 训练实现 | `../tools/train-*.py`、`fit-*.py`、`learn-control-practice.py`、`arena_rl.py`、`arena_route_learning.py` |
| 游戏运行推理 | `../shared/ai/` |
| 数据协议 | `../shared/training/` |
| 评估证据 | `../../docs/arena/` |
| 发布权重 | `../shared/` 根级策略 JSON；不经格式化工具处理 |

训练脚本可能写入权重、轨迹或远程服务，必须按明确任务执行。维护检查只解析语法和引用，不启动这些脚本。
