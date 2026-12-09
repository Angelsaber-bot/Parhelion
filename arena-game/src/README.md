# Arena 客户端

从 `main.ts` 进入，`game.ts` 组装对局。规则在 `../shared/`，服务在 `../server/` 与 `../worker/`。

| 目录 | 功能 |
|---|---|
| `input/` | 键鼠输入、手势瞄准与手部追踪 |
| `player/` | 角色动作、瞄准、本地预测与手感 |
| `rendering/` | 场景、相机、光照、材质与战斗效果 |
| `audio/` | 合成音效与声音混合 |
| `network/` | 会话、房间、输入发送、快照与训练传输 |
| `weapons/` | 武器模型、持握、换弹与军械库 |
| `cosmetics/` | 皮肤、涂装与收藏外观 |
| `ui/` | 大厅、配装、HUD、设置与结果 |
| `assets/` | 构建时导入的资源 |

地图、角色制作及导出资产在运行代码之外。详见 [架构](../../ARCHITECTURE.md) 和 [功能导览](../../docs/PROJECT_GUIDE.md)。
