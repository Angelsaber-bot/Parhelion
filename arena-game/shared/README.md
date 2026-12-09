# Arena 共享规则

浏览器预测、本机 Colyseus、Cloudflare Worker 与训练环境复用此处规则。不要依赖 DOM 或 Three.js。

| 位置 | 责任 |
|---|---|
| `sim.ts`、`match.ts`、`room.ts` | 输入推进、对局和房间状态 |
| `content.ts`、`manifest.ts` | 内容常量和兼容性 |
| `protocol.ts`、`peerInvite.ts` | 消息协议、版本和邀请 |
| `physics/` | 几何碰撞、射线与导航 |
| `maps/` | 已制作地图注册与训练场 |
| `combat/` | 命中、投掷物、后坐力、战斗观测与统计 |
| `characters/` | 英雄目录、状态和签名外观 |
| `ai/` | 策略解析与运行时推理 |
| `training/` | 数据协议、演示视图、模仿数据与评估报告 |

根级 JSON 是现有发布权重与拟合参数，保持原路径与内容，详见 [AI 索引](ai/README.md)。
