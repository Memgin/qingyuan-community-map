# v3.6 工作进度

基线：Android 3.0.1-rc3（26）+ 同工作区后端（含未提交改动）。目标：3.6.0 源码候选版。
工作方式：WorkBuddy 单人承担全部角色；未安装 Android Studio/SDK/Gradle/ADB/模拟器，未部署、未推送、未接触生产数据库、未调用付费 API。

|阶段|负责人|状态|入口与文件|测试命令及结果|阻塞与下一步|
|---|---|---|---|---|---|
|公共契约|集成（WorkBuddy）|✅ 源码完成|extensions/shared/{contracts,store,flags,host}.js + styles.css；lumina-v3-ui.js 新增受控入口 submitExternalMembers/getFinalRouteSnapshot|check-wiring W1/W2/W4 全过|无|
|v31|WorkBuddy|✅ 源码完成（JS 已测，原生未编译）|导入需求卡片 → boot.js renderImportPanel；v31/{import,redact,review,capture}.js；kotlin capture 三适配器|node scripts/lumina36/v31/import.test.mjs → 5/5|OCR/语音未接通；手动文本真实可用|
|v32|WorkBuddy|✅ 源码完成（本地已测，云端未部署）|同行房间卡片；v32/{client,sync,room-view}.js；functions/_lib/lumina/{rooms,room-store}.js；api.js 10 条路由；migrations/migration-lumina-rooms.sql|node scripts/lumina36/v32/rooms.test.mjs → 4/4（Memory 存储）|线上 D1 未验证；服务未部署|
|v33|WorkBuddy|✅ 源码完成|路网矩阵卡片；v33/{matrix,provider,cache,edge-editor}.js|node scripts/lumina36/v33/matrix.test.mjs → 3/3|远程路网无凭据未接；fixture 标记模拟|
|v34|WorkBuddy|✅ 源码完成（JS 已测，原生未编译）|结果页「开始守护」悬浮条；v34/{session,risk,proposal,timeline}.js；kotlin mobility 适配器|node scripts/lumina36/v34/guardian.test.mjs → 6/6|后台定位未实现（预留）；真机定位未验收|
|v35|WorkBuddy|✅ 源码完成|出行记忆卡片；v35/{memory,confidence,preferences}.js|node scripts/lumina36/v35/memory.test.mjs → 5/5|无|
|v36|WorkBuddy|✅ 源码完成（模拟手表贯通，真实 SDK 未接）|设备协同卡片 + 模拟手表面板；v36/{protocol,device-hub,watch-preview}.js；kotlin companion 适配器|node scripts/lumina36/v36/companion.test.mjs → 3/3|设备型号与 OPPO SDK 未核实|
|六模块集成|集成|✅ 完成|scripts/lumina36/integration/e2e.test.mjs|E01/E02/S01/S02 → 4/4|无|
|接线检查|集成|✅ 完成|scripts/lumina36/check-wiring.mjs|全项通过（静态检查，不证明编译）|无|
|总回归|集成|✅ 完成|scripts/lumina36/run-all.mjs|新测试 + 旧 rc3 回归全部通过（隔离树复跑）|rc4 暂存事项未处理（按任务书）|

## 已完成的公共修改
- `lumina-v3-ui.js`：新增受控入口 `submitExternalMembers` / `getFinalRouteSnapshot`（扩展层提交已确认数据与只读快照的唯一合法路径）。
- `lumina-v3-engine.js`：唯一最小修改——总预算正则支持「我们三个人加起来」（验收夹具要求），rc3 回归仍 4/4。
- `index.html`：注册 26 个扩展脚本（shared → 模块 → boot）+ styles.css + fixture 矩阵内联；首页「v3.6 扩展」卡片与「v3.6 功能开关」面板。
- `WebSecurityPolicy.kt`：LUMINA_ALLOWED_BRIDGE_OPS 增加 6 个 ext36 桥 op（白名单，未接原生分发）。
- `build.gradle.kts`：versionName=3.6.0-dev / versionCode=27（源码候选版）。

## 下次续接
本轮任务已全部完成到「源码阶段可交接」。剩余工作均属负责人验证范围（见 HANDOFF.md 待验证清单）：Gradle 编译、模拟器/真机、OCR/语音权限、线上 D1 迁移、真实双端网络、手表联调、AI 额度与匿名检查。

## 后续验证

Android 编译、模拟器、真机、云端部署、付费模型、真实设备联调均未执行——本轮不执行、不伪造结果。
