# 共享客户端模块

World 与 Arena 直接导入这里的源码，各自拥有自己的 Three.js 实例；这里不引入游戏规则和独立的 Three.js 依赖。

| 目录 | 入口与职责 |
|---|---|
| `i18n/` | `i18n.ts`：语言切换、DOM 翻译；`locales.ts`：中英词条 |
| `settings/` | `settings.ts`：键位、灵敏度、图形设置与持久化；`settings.css`：设置界面 |
| `rendering/` | `postScale.ts`：后处理缓冲缩放；`rimLight.ts`：角色边缘光 |

新增能力先确认是否确实被两种模式共用。模块保持轻量，游戏专用逻辑放回各模式。调用方与数据流见 [架构](../ARCHITECTURE.md)。
