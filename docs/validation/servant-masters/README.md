# 三位从者的 Blender 制作与验收

制作基线为 `1070651`。以下三个工程是角色的权威源文件。每份包含绑定网格、恢复参考、可编辑材料、打包贴图、动作、脸部表情、摄影棚和转台。

| 角色 | Blender 工程 | 制作记录 | 渲染对比 | 游戏实机 |
| --- | --- | --- | --- | --- |
| 贞德 | [Jeanne_Master.blend](../../../assets/characters/jeanne/authoring/Jeanne_Master.blend) | [造型、绑定与导出](../../../assets/characters/jeanne/authoring/README.md) | [原版与精修版](../../../assets/characters/jeanne/authoring/renders/comparison.webp) | [World](../../../assets/characters/jeanne/authoring/renders/world.webp) · [Arena 动作](../../../assets/characters/jeanne/authoring/renders/arena-actions.webp) |
| 奥兹曼迪亚斯 | [Ozymandias_Master.blend](../../../assets/characters/ozymandias/authoring/Ozymandias_Master.blend) | [造型、绑定与导出](../../../assets/characters/ozymandias/authoring/README.md) | [原版与精修版](../../../assets/characters/ozymandias/authoring/renders/comparison.webp) | [World](../../../assets/characters/ozymandias/authoring/renders/world.webp) · [Arena 动作](../../../assets/characters/ozymandias/authoring/renders/arena-actions.webp) |
| 秦始皇 | [QinShiHuang_Master.blend](../../../assets/characters/qin-shi-huang/authoring/QinShiHuang_Master.blend) | [造型、绑定与导出](../../../assets/characters/qin-shi-huang/authoring/README.md) | [原版与精修版](../../../assets/characters/qin-shi-huang/authoring/renders/comparison.webp) | [World](../../../assets/characters/qin-shi-huang/authoring/renders/world.webp) · [Arena 动作](../../../assets/characters/qin-shi-huang/authoring/renders/arena-actions.webp) |

## 可编辑性

在 Blender 5.2.2 LTS 的独立进程中重新打开三份母版，逐张读取打包图像，检查骨架修改器、全部 56 个面部目标及拆件的表情驱动。第 1 帧与第 61 帧的转台角度相差 180°。原始 Idle 另存为参考动作。World 的默认服装修形为 0，Arena 由角色显示层驱动下蹲修形。两次独立的 Blender 导出分别比较了三个 World GLB 的 SHA-256；每个角色的两份输出逐字节相同。

## 资产

体积单位为十进制 MB。每份角色 manifest.json 记录完整字节数、源工程及运行时摘要、骨骼名称、挂点、动作范围、纹理尺寸及各集合的网格清单。

| 角色 | 母版 | World GLB | World 传输 | Arena GLB | World / Arena 三角面 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 贞德 | 33.02 | 29.67 | 12.05 | 4.82 | 390,452 / 125,303 |
| 奥兹曼迪亚斯 | 13.85 | 11.25 | 4.50 | 4.46 | 204,446 / 120,610 |
| 秦始皇 | 12.81 | 12.53 | 5.56 | 4.79 | 147,931 / 120,071 |

## 实机与限制

使用隔离的发布候选构建，在 Chrome 中进入 World 招募三人，抽查实际场景、技能和终结技；进入 Arena 离线对局，检查远端角色渲染及射击、换弹。另用 Arena 实际角色与武器预览器采样每人十种姿势。每个 renders 目录保存现场截图、原始对比 PNG 及动作图版。World 的 49 个角色和动作测试、Arena 的 56 个相关测试通过，七份 Arena 发布资产的摘要校验通过。检查范围不含低端硬件多人对局性能测量。

贞德的旗帜在部分角度会遮住肩部。奥兹曼迪亚斯保留原凉鞋与分件指根。秦始皇保留 25 骨悬浮骨架，手指缺少独立动作。衣料使用骨骼和姿态修形，极端交臂、深蹲与近身武器动作仍可能出现局部穿插。
