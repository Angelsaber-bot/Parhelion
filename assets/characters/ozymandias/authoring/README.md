# 奥兹曼迪亚斯 Blender 制作母版

权威源文件为本目录中的 `Ozymandias_Master.blend`。使用 Blender 5.2.2 LTS 保存。恢复基线为 Git 提交 `1070651` 的本地 editable 工程。检查过桌面、文稿、下载目录、Spotlight 索引及贞德历史交付包。找到的旧工程来自运行时网格恢复，本轮在 Blender 中完成拆件、塑形、表情编辑、材料制作和绑定。后续修改请直接保存在此母版中。

## 造型与拓扑

重塑下颌、鼻梁、颧部和嘴角，调高一侧眉眼，重绘金色虹膜。调整肩峰、胸大肌与腹部体积，制作扫向额角的三束刘海和两束鬓发。移除胸侧的旧直板，用躯干表面采样定位八片弧形护甲。在宽领下缘制作有包边的嵌珐琅羽片。重建左右手掌至腕口的连续皮革曲面，沿旧指骨衔接指根。分离裤装、前垂片、流苏和披风。

当前有 120 个可导出的编辑网格。面部主体恢复了 1,888 个四边面，双手集合有 2,252 个四边面。转换沿已有布线进行，保留 UV 边界、材质分界及硬边。分件沿网格岛处理。新增金属或布面保留曲面控制笼、细分、实体化或倒角修改器，具体堆栈可在各对象上查看。关闭的 Recovery 集合保存恢复时的绑定网格。

## 动画与表情

共有 63 根骨骼、56 个原有面部形态键。选择 `Face` 对象，在网格数据的 Shape Keys 面板调整 `target_0` 至 `target_55`。拆出的虹膜、眼白、眉睫和口腔通过驱动器跟随。贴图全部打包，可在 Shading 工作区检查材质，在 Image Editor 中继续绘制。虹膜使用独立 UV。

选中骨架，在 Action Editor 选择 Idle, Ozy_Regal, Run, Walk。精修的 Idle 在 cape.L, cape.R, chest 上加入周期性运动，保留 `Archive • release Idle` 供对照。肩、肘和腕旁修改了 534 处顶点权重，沿用现有骨名和挂点。完整清单见 `manifest.json`。

Arena 的下蹲由髋部后移、下沉与双腿逆向运动学实现。脚目标取自动作当前采样。衣料对象 Royal mantle, Kilt embroidery, Apron panels and fringe, Linen kilt 包含 `Arena_Crouch` 修形，可手动在 0 到 1 之间预览。游戏按下蹲混合量同步驱动。低速移动选用原生 Walk，冲刺沿用 Run；腾空时双足按速度收起，秦始皇使用较小幅度。持械、射击、换弹、近战及技能由游戏动作层与原生片段组合。

## 摄影棚

默认相机是 `Full figure`。在 Scene Properties 的 Camera 选择 `Portrait`、`Front`、`Profile`、`Rear` 或 `Turntable`。转台第 1 至 121 帧旋转一周。渲染采用 Cycles 和三盏面积灯，前后对比使用相同灯位、镜头和动作相位。查看 `renders/comparison.webp`、`renders/motion-comparison.webp` 或对应原尺寸 PNG。制作时参考了 Arc System Works 在 GDC 对面部轮廓、近景细节和法线控制的讲解。[制作演讲](https://media.gdcvault.com/gdc2015/presentations/Motomura_Junya_GuiltyGearXrd.pdf)

## 导出

在仓库根目录运行以下命令。第一条从母版生成 World GLB 和运行时传输文件，第二条从该结果构建 Arena 优化副本。仅生成检查用 GLB 时可省去 `--publish`。

```sh
python3 assets/characters/atelier/build.py --hero ozymandias --publish
(cd world && node --import tsx tools/build-arena-heroes.ts --heroes=ozymandias)
```

桌面交付包附独立的 `export_master.py`。在解压后的角色目录中运行以下命令即可导出 World GLB。

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b Ozymandias_Master.blend -t 1 --python-exit-code 1 -P export_master.py -- World.glb
```

导出在后台进程中临时合并 Body 和 Face，烘焙可见构造修改器，统一 glTF 顶点色通道，排除摄影棚和恢复网格。导出器不回存母版。当前 World 为 204,446 三角面，Arena 为 120,610 三角面。Arena 使用 meshopt、量化、WebP 和 1024 像素纹理上限。尺寸和摘要在清单中。

## 剩余限制

凉鞋及脚趾保留恢复件的造型。手套指根与掌面仍是分件。前垂片有蹲姿修形，斜向交臂或极端膝位仍可能相交。 动作检查覆盖固定采样与实机片段，未穷举所有玩家输入、武器与镜头组合。
