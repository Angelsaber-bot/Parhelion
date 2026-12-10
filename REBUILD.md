# 恢复开发与交付

1. 在仓库根目录检查 `git status -sb`，用 ASSET_INDEX.md 定位编辑源。若从桌面副本恢复，按右列还原仓库路径，并用 `shasum -a 256 文件名` 比对。基线为 b0000c5。
2. 使用 Node.js 22.22.2+ 或 24.15.0+。新检出执行 `npm run setup`。分别以 `npm run dev:world`、`npm run dev:arena` 开发。已有本地整站构建可用 `npm start` 打开 http://127.0.0.1:4173/。
3. 三个精修角色使用 Blender 5.2.2。在仓库根目录执行 `python3 assets/characters/atelier/build.py --hero jeanne` 可生成检查用 World GLB。确认模型后加 `--publish` 生成传输文件；随后执行 `(cd world && node --import tsx tools/build-arena-heroes.ts --heroes=jeanne)` 生成 Arena GLB。另两名使用 ozymandias、qin-shi-huang。Jeanne 的 gzip 分两片，按清单顺序拼接后解压。使用 ARENA_HEROES_MANIFEST.json 对照原始 GLB 及 Arena 摘要。
4. 其余从者按各自 remaster_v2 或 runtime_revision2 的 README 操作。地图以 arena/source、arena-maps 下各图 source 和 world/tools 的区域生成器为入口；先检查脚本写入位置与 Git 差异。基础武器原交付脚本位于 authoring/Weapons/source，归档中保留原路径假设，应先在临时目录按原包布局恢复后再运行。
5. 需要发布运行改动时执行 `npm run build` 生成 site/dist。已登录 Cloudflare 的维护者可运行根目录的 Deploy Website.command 发布 site/dist/public；Arena 服务端有改动时使用 Deploy Arena Server.command。核查站点首页与对应模式入口。纯整理提交使用 [skip ci] 保留线上版本。
6. 便携 ZIP 位于 ~/Desktop/Parhelion-Archives/Parhelion-Assets-b0000c5.zip。可用 `unzip -tq ~/Desktop/Parhelion-Archives/Parhelion-Assets-b0000c5.zip` 校验后解压。历史交付包另存于同级 Previous deliveries。
