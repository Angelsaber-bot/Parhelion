# World 运行代码

完整功能表与数据流见 [架构](../../ARCHITECTURE.md)。音频位于 `audio/worldAudio.ts`，物理支撑与输入接线保持在现有 `player/`、`map/` 和 `main.ts` 生命周期中。

启动入口是 `main.ts`。功能实现按子目录归类，完整分工和展示顺序见 [项目导览](../../docs/PROJECT_GUIDE.md)。

地图、角色的制作工具和源资产位于运行代码之外；自动测试和旧实现对照也单独存放。新增代码请放到相应功能目录。
