# AI 运行时推理

`bot.ts` 接入机器人；`botObservation.ts` 构造观测；`botLocomotion.ts` / `botNeuralControl.ts` 处理动作；`neuralPolicy.ts` 解析并运行策略；`releasedBotPolicy.ts` 接入发布权重。其余模块负责感知、路线与兼容策略。

这里是游戏运行时代码。训练命令在 [scripts/](../../scripts/README.md)，Python 训练实现仍在 `../../tools/`；正式评估在 `../../scripts/evaluation/`，共享数据格式在 `../training/`。

权重与拟合参数固定为 `../directPolicy.json`、`../directPolicyV5.json`、`../botTacticsModel.json`、`../fragAim.json`。CI、发布工具和训练续接依赖这些路径，工程整理不移动或改写它们。检查点保留 `../../tools/checkpoints/` 和 `../../../docs/arena/checkpoints/`。手势识别模型另在 `../../public/gesture-model/`。
