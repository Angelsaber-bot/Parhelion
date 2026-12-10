# 秦始皇 Blender 制作母版

权威源文件为本目录中的 `QinShiHuang_Master.blend`。使用 Blender 5.2.2 LTS 保存。恢复基线为 Git 提交 `1070651` 的本地 editable 工程。检查过桌面、文稿、下载目录、Spotlight 索引及贞德历史交付包。找到的旧工程来自运行时网格恢复，本轮在 Blender 中完成拆件、塑形、表情编辑、材料制作和绑定。后续修改请直接保存在此母版中。

## 造型与拓扑

调整眼尾、颧面、唇部和下巴，单独重绘朱红虹膜。修整长发落点，重做左右分缝刘海，在原有玉座上构造两层弧形冠架。调整下袍和飘带褶向，缩回武器一侧的袖口体积，向后上方移动垂落袖料，构造翻袖贴边。保留蝶翼与升空飘带。

当前有 54 个可导出的编辑网格。面部主体恢复了 1,917 个四边面，双手集合有 1,867 个四边面。转换沿已有布线进行，保留 UV 边界、材质分界及硬边。分件沿网格岛处理。新增金属或布面保留曲面控制笼、细分、实体化或倒角修改器，具体堆栈可在各对象上查看。关闭的 Recovery 集合保存恢复时的绑定网格。

## 动画与表情

共有 25 根骨骼、56 个原有面部形态键。选择 `Face` 对象，在网格数据的 Shape Keys 面板调整 `target_0` 至 `target_55`。拆出的虹膜、眼白、眉睫和口腔通过驱动器跟随。贴图全部打包，可在 Shading 工作区检查材质，在 Image Editor 中继续绘制。虹膜使用独立 UV。

选中骨架，在 Action Editor 选择 Idle, RegalHover, Run, Walk。精修的 Idle 在 chest, hair.long, ribbon.L, ribbon.R 上加入周期性运动，保留 `Archive • release Idle` 供对照。肩、肘和腕旁修改了 694 处顶点权重，沿用现有骨名和挂点。完整清单见 `manifest.json`。

Arena 的下蹲由髋部后移、下沉与双腿逆向运动学实现。脚目标取自动作当前采样。衣料对象 Imperial robe, Sleeve lining L, Sleeve lining R 包含 `Arena_Crouch` 修形，可手动在 0 到 1 之间预览。游戏按下蹲混合量同步驱动。低速移动选用原生 Walk，冲刺沿用 Run；腾空时双足按速度收起，秦始皇使用较小幅度。持械、射击、换弹、近战及技能由游戏动作层与原生片段组合。

## 摄影棚

默认相机是 `Full figure`。在 Scene Properties 的 Camera 选择 `Portrait`、`Front`、`Profile`、`Rear` 或 `Turntable`。转台第 1 至 121 帧旋转一周。渲染采用 Cycles 和三盏面积灯，前后对比使用相同灯位、镜头和动作相位。查看 `renders/comparison.webp`、`renders/motion-comparison.webp` 或对应原尺寸 PNG。制作时参考了 Arc System Works 在 GDC 对面部轮廓、近景细节和法线控制的讲解。[制作演讲](https://media.gdcvault.com/gdc2015/presentations/Motomura_Junya_GuiltyGearXrd.pdf)

## 导出

在仓库根目录运行以下命令。第一条从母版生成 World GLB 和运行时传输文件，第二条从该结果构建 Arena 优化副本。仅生成检查用 GLB 时可省去 `--publish`。

```sh
python3 assets/characters/atelier/build.py --hero qin-shi-huang --publish
(cd world && node --import tsx tools/build-arena-heroes.ts --heroes=qin)
```

桌面交付包附独立的 `export_master.py`。在解压后的角色目录中运行以下命令即可导出 World GLB。

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b QinShiHuang_Master.blend -t 1 --python-exit-code 1 -P export_master.py -- World.glb
```

导出在后台进程中临时合并 Body 和 Face，烘焙可见构造修改器，统一 glTF 顶点色通道，排除摄影棚和恢复网格。导出器不回存母版。当前 World 为 147,931 三角面，Arena 为 120,071 三角面。Arena 使用 meshopt、量化、WebP 和 1024 像素纹理上限。尺寸和摘要在清单中。

## 剩余限制

原骨架仅有手掌骨，没有逐指骨。张开的手型可以编辑，逐指抓握需要扩展绑定。宽袖使用骨骼和固定修形，极端贴身握剑时仍可能碰到武器。 动作检查覆盖固定采样与实机片段，未穷举所有玩家输入、武器与镜头组合。
