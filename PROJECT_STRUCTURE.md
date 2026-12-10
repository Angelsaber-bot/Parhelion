# 资产目录与源文件

桌面资产库按用途排列。ASSET_INDEX.md 逐文件记录交付位置、仓库路径及 SHA-256。脚本中的相对路径以仓库布局为准。仓库 authoring/ 保存本次从原交付包找回的编辑资源，Previous/ 保存早期版本。

| 桌面目录 | 仓库中的制作与运行位置 |
|---|---|
| Characters/Player/Fujimaru | assets/characters/player_v2/authoring/Chaldea_Editable_Master.blend，另存早期 player、头部与 VRM 资源 |
| Characters/Servants | assets/characters 下的七名从者，Artoria 同时使用 saber、artoria_refined 和 authoring/Artoria |
| Characters/NPCs、Enemies | assets/characters/residents_v2/Main_Cast.blend、assets/enemies/kyoto/Kyoto_Ashigaru_Yari.blend；敌人运行模型在 world/public/assets/enemies |
| Characters/Shared | 共享导出器在 assets/characters/atelier；姿态、动画混合与角色表现代码在 world/src/characters 等目录 |
| Weapons | authoring/Weapons/blender 有总装、五把枪与三件近战原档。assets/weapons/registry.json 对应八件基础模型；structural_v1/manifest.json 对应四十件造型及其武器 ID。表面涂装在 arena-game/src/cosmetics，投掷物在 arena-game/src/rendering/grenades.ts |
| Maps/Arena | arena/assets/aster_research_station.blend；arena/source 和 arena-maps 各图的 source、assets、runtime 分别保存生成器、导出和关卡数据 |
| Maps/World、Environment | world/tools/gen 保存区域、建筑、植被与道具生成器，world/src/environment 保存区域材质逻辑，world/public/assets 保存地形 GLB、分流文件和布局 |
| Audio、UI | 两个客户端的 src/audio 包含合成音频代码；arena-game/public/avatars、world/assets、arena-game/src/assets 和 site/web/assets 保存头像、界面与网站图像 |
| Documentation | 索引、重建与交接说明。地图贴图位于各图 assets/materials；角色内嵌纹理、骨架和 Actions 随原模型保存 |

## 从者母版

以下路径相对 assets/characters/。b0000c5 的三个母版各有 authoring/manifest.json，含 masterSha256 与运行导出摘要。

- jeanne/authoring/Jeanne_Master.blend
- ozymandias/authoring/Ozymandias_Master.blend
- qin-shi-huang/authoring/QinShiHuang_Master.blend

Blackbeard 使用 blackbeard/blackbeard_editable.blend，帽子和燧发枪有各自的工程。Musashi 使用 musashi/Musashi_Editable.blend，Napoleon 使用 napoleon/napoleon_mounted_editable.blend，Artoria 的原生 Saber 工程为 saber/saber_contract_servant.blend。四者最终运行修订还依赖各角色目录 README 中的脚本和 GLB。桌面按角色归集旧版、预览及两端导出。原始 Artoria_Pendragon.blend 仅在本机交付，来源关联未核实。

## 已知源文件缺口

三个精修母版保留了历史运行网格恢复的来源，未找到更早的原始高模。居民共用 Main_Cast。除京都足轻外，未找到与其余敌人逐一对应的 Blender 工程。除 Aster 外未找到独立地图 Blender 场景；World 区域、建筑和道具可从对应生成器维护。四十件结构皮肤及投掷物有程序化制作代码，未找到逐件 Blender 工程。程序化资产、嵌入模型的贴图和动画均按实际载体收录。

旧地图、历史交付包及临时工作区中保留下来的制作脚本归入桌面 Parhelion-Archives。旧交付文件夹、用户数据、训练数据及 Git 历史保留原位。
