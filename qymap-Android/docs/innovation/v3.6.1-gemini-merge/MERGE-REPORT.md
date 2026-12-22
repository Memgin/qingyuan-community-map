# 清远社区共享地图 · v3.6.1 源码合并报告（MERGE-REPORT）

> 合并完成时间：2026-12-19 19:52  
> 合并目标 `T`：`C:\Users\linmi\Desktop\map`（Android 工程 `T\qymap-Android`，模块 `:qymap-app`）  
> 只读来源 `S`：`C:\Users\linmi\Desktop\map-workbuddy`（全程未修改）  
> 共同基线 `B`：`C:\Users\linmi\Desktop\map\Lumina-rc3-to-v3.6-WorkBuddy-Source.zip`（SHA-256 校验通过：`d9df4da22d946e03b60180fa52530858320593a498f1e027d0c1cec880cf2b27`）  
> Git 基线：`master @ 08615b3`（未自动提交、未推送、未重置或清理用户文件）

---

## 1. 备份位置

- 私有本地备份目录（位于系统临时目录，不参与打包或 Git 提交）：  
  `C:\Users\linmi\AppData\Local\Temp\qymap_v361_merge_backup_2026-12-19T11-48-00-945Z`
- 备份清单文件：`manifest.json`（包含全部 10 个待修改文件的原始字节副本与合并前后 SHA-256、54 个新增文件清单与哈希、5 个跳过文件清单，以及原始配置保护哈希，未在共享报告中输出任何密钥原文）。

---

## 2. 新增文件清单（共 54 项，另有 5 项同内容跳过）

- **后端房间服务与迁移脚本（3 项，均位于原 `T` 根目录，未在 `qymap-Android` 内另建后端）**：
  - `functions/_lib/lumina/room-store.js`
  - `functions/_lib/lumina/rooms.js`
  - `migrations/migration-lumina-rooms.sql`（仅带入源码，未连接或修改线上数据库）
- **Lumina 扩展层（27 项，完整覆盖 `shared` + `v31`–`v36` + `boot.js`）**：
  - `qymap-Android/qymap-app/src/main/assets/lumina/extensions/boot.js`
  - `shared/`：`contracts.js`, `flags.js`, `host.js`, `store.js`, `styles.css`
  - `v31/`（多模态输入）：`capture.js`, `import.js`, `redact.js`, `review.js`
  - `v32/`（多人同行房间）：`client.js`, `room-view.js`, `sync.js`
  - `v33/`（道路时间矩阵）：`cache.js`, `edge-editor.js`, `matrix.js`, `provider.js`
  - `v34/`（行程守护）：`proposal.js`, `risk.js`, `session.js`, `timeline.js`
  - `v35/`（个性化记忆）：`confidence.js`, `memory.js`, `preferences.js`
  - `v36/`（设备协同）：`device-hub.js`, `protocol.js`, `watch-preview.js`
- **Kotlin 原生适配器（5 项）**：
  - `qymap-Android/qymap-app/src/main/kotlin/com/qingyuan/communitymap/capture/MediaPickerContract.kt`
  - `qymap-Android/qymap-app/src/main/kotlin/com/qingyuan/communitymap/capture/OcrServiceAdapter.kt`
  - `qymap-Android/qymap-app/src/main/kotlin/com/qingyuan/communitymap/capture/SystemSpeechAdapter.kt`
  - `qymap-Android/qymap-app/src/main/kotlin/com/qingyuan/communitymap/companion/CompanionTransport.kt`
  - `qymap-Android/qymap-app/src/main/kotlin/com/qingyuan/communitymap/mobility/MobilityEventAdapter.kt`
- **自动化测试与夹具（12 项）**：
  - `qymap-Android/scripts/lumina36/check-wiring.mjs`
  - `qymap-Android/scripts/lumina36/run-all.mjs`
  - `qymap-Android/scripts/lumina36/fixtures/`：`demo-36.json`, `guardian-sample.json`, `matrix-edges.json`
  - `qymap-Android/scripts/lumina36/integration/e2e.test.mjs`
  - `qymap-Android/scripts/lumina36/v31/import.test.mjs` ~ `v36/companion.test.mjs`（6 项）
- **队友交接文档（7 项新增，5 项同内容跳过）**：
  - 新增 `qymap-Android/docs/innovation/v3.6-workbuddy/`：`API.md`, `DEPENDENCIES.md`, `HANDOFF.md`, `MIGRATION.md`, `TEST-REPORT.md`
  - 新增 `qymap-Android/docs/innovation/v3.6.1-workbuddy/`：`06-代码变更清单.md`, `PROGRESS.md`
  - 跳过同内容（5 项）：`docs/innovation/v3.6.1-workbuddy/01`–`05`

---

## 3. 修改文件清单（共 10 项）

| 文件路径 | 合并方式 | 说明 |
|---|---|---|
| `functions/_lib/api.js` | `T === B` 增量直合 | 保留原有 `interpret`、登录及其他 API，接入 `rooms` 导入、分发与鉴权 |
| `qymap-Android/docs/innovation/v3.6-workbuddy/PROGRESS.md` | `T === B` 增量直合 | 队友历史进度记录 |
| `qymap-Android/qymap-app/build.gradle.kts` | `T === B` 增量直合 | 保留原包名与签名读取，版本升至 `3.6.0-dev` / `versionCode = 27` |
| `qymap-Android/qymap-app/src/main/AndroidManifest.xml` | `T === B` 增量直合 | 仅新增 `RECORD_AUDIO` 运行时权限（供本地语音采集桥使用），包名未变 |
| `qymap-Android/qymap-app/src/main/assets/lumina/lumina-v3-engine.js` | `T === B` 增量直合 | 队友 v3.6 引擎适配改动 |
| `qymap-Android/qymap-app/src/main/assets/lumina/lumina-v3-ui.js` | `T === B` 增量直合 | 队友 v3.6 扩展层对接改动 |
| `qymap-Android/qymap-app/src/main/java/com/qingyuan/communitymap/MainActivity.java` | `T === B` 增量直合 | 扩展资源策略映射与受控桥配套 |
| `qymap-Android/qymap-app/src/main/kotlin/com/qingyuan/communitymap/security/WebSecurityPolicy.kt` | `T === B` 增量直合 | 新增扩展资源安全键解析与房间 API 精确方法白名单 |
| `qymap-Android/qymap-app/src/main/assets/lumina/index.html` | **三方差异合并** | 见第 4 节 |
| `qymap-Android/qymap-app/src/test/kotlin/com/qingyuan/communitymap/security/WebSecurityPolicyTest.kt` | **三方差异合并** | 见第 4 节 |

---

## 4. 冲突文件及解决方式（2 项三方差异文件）

1. **`qymap-Android/qymap-app/src/main/assets/lumina/index.html`**：
   - 差异原因：`T` 保留真实地图配置（原第 349、357 行），`B` 为脱敏副本；`S` 相对 `B` 在第 1842 行 `<script src="lumina-v3-ui.js"></script>` 后纯插入 29 行扩展资源引用（含 `styles.css`、fixture 数据、26 个 JS 脚本且 `boot.js` 最后加载）。
   - 解决方式：完整保留 `T` 原文及第 349、357 行配置，仅在第 1842 行后插入该 29 行块，无重复插入；总行数 `1874`。
2. **`qymap-Android/qymap-app/src/test/kotlin/com/qingyuan/communitymap/security/WebSecurityPolicyTest.kt`**：
   - 差异原因：`T` 保留原第 96 行测试，`S` 相对 `B` 在类结束 `}` 前新增 85 行（扩展资源键校验 + 房间 API 白名单单测）。
   - 解决方式：完整保留 `T` 原有测试，将 85 行新增测试精确插入类作用域末尾，无重复测试名，编译与运行 14/14 全部通过。

---

## 5. 原始配置保留核验（仅报告布尔结果，不输出密钥原文）

- `lumina/index.html` 第 349 行与合并前逐字一致：`true`
- `lumina/index.html` 第 357 行与合并前逐字一致：`true`
- `qymap-Android/local.properties`（本机 SDK 配置）未改动：`true`
- `qymap-Android/keystore.properties`（签名配置）未改动：`true`
- `assets/www/index.html` 与 `assets/www/app.js`（原始 Web 资源）未改动：`true`
- 队友目录 `C:\Users\linmi\Desktop\map-workbuddy` 全程只读未改动：`true`
- 未复制黑名单项（`.idea` / `.gradle` / `.kotlin` / `.workbuddy` / `build` / `local-deliverables` / `local.properties` / APK / 密钥等）：`true`

---

## 6. 所有测试执行结果

| 检查项 | 命令 | 退出码 | 实际结果 |
|---|---|---:|---|
| 后端语法检查 | `node --check functions/_lib/api.js`、`rooms.js`、`room-store.js` | `0` | 3/3 通过 |
| 模块接线检查 | `node scripts/lumina36/check-wiring.mjs` | `0` | 全部通过（27 个扩展资源磁盘与 HTML 引用完全一致） |
| 6 大模块 + 集成 + rc3 回归 | `node scripts/lumina36/run-all.mjs` | `0` | **10/10 通过**（`v31`–`v36`, `integration`, 隔离树 `legacy:cross-batch` / `legacy:controller` / `legacy:experiments`） |
| 跨批次反例复核 | `node docs/innovation/v3.0.1-rc2/review-cross-batch.cjs` | `0` | 通过（正反序均 `no_interruption_needed`, `['A','B']`, 0 元） |
| Web 静态资源审计 | `node scripts/verify-web-assets.mjs` | `0` | **70/70 通过** |
| Android JVM 单元测试 | `.\gradlew.bat :qymap-app:testDebugUnitTest` | `0` | **18/18 通过**（`SpotDataNormalizerTest` 4 项 + `WebSecurityPolicyTest` 14 项，0 失败 0 跳过） |
| Android Debug Lint | `.\gradlew.bat :qymap-app:lintDebug` | `0` | 通过（0 Errors） |
| 实机/模拟器冒烟 | `adb devices -l` | — | **待测**（当前无已连接设备/运行中模拟器，未发起真实模型或线上房间请求） |

---

## 7. Gradle 编译与 APK 内容核验结果

- Gradle Sync：`Sync finished successfully.`
- `.\gradlew.bat :qymap-app:testDebugUnitTest :qymap-app:assembleDebug :qymap-app:assembleDebugAndroidTest :qymap-app:lintDebug`：**`BUILD SUCCESSFUL in 56s`**（exit `0`）。
- `aapt2 dump badging` 核验：`package: name='com.qingyuan.communitymap' versionCode='27' versionName='3.6.0-dev'`。
- **APK 内部资源一致性核验**：
  - `assets/lumina/extensions/*` 实测打包数量：**27 / 27**，与源码 SHA-256 失配数：**0**。
  - `assets/lumina/index.html` 与合并后源码 SHA-256 一致：**`True`**。

---

## 8. 新生成的 Debug APK 路径

- Debug APK：`C:\Users\linmi\Desktop\map\qymap-Android\qymap-app\build\outputs\apk\debug\qymap-app-debug.apk`
- SHA-256：`D23ADDF49B5F3D7448CF4FAD02732C277F8BF921179305D349D0B150799982EC`
- AndroidTest APK：`C:\Users\linmi\Desktop\map\qymap-Android\qymap-app\build\outputs\apk\androidTest\debug\qymap-app-debug-androidTest.apk`

---

## 9. 尚未解决的问题（留待下一阶段处理）

1. **设备冒烟待测**：合并验证时 `adb devices -l` 无在线设备，真机/模拟器安装启动与六大扩展入口冒烟测试标记为待测。
2. **已知下一阶段功能整改项（按任务书本轮不改动）**：既有采纳保存失败、延误丢失、多人答题未接通及 `v3.6.1-rc2` 功能整改、线上 Cloudflare 后端部署与 D1 数据库迁移（`migrations/migration-lumina-rooms.sql`）均留待下一阶段。

---

## 10. 回退操作说明

如需完整回退本次合并（不清空任何目录、不覆盖用户后续编辑）：

1. 读取备份清单：`C:\Users\linmi\AppData\Local\Temp\qymap_v361_merge_backup_2026-12-19T11-48-00-945Z\manifest.json`。
2. 对 `manifest.modified` 中的 10 个文件，先比对当前 `T` 中文件 SHA-256 是否仍等于 `postMergeSha256`（确认未被用户再次编辑），匹配后再从备份目录 `files/` 按相对路径复制覆盖恢复。
3. 对 `manifest.added` 中的 54 个新增文件，逐一核对当前哈希等于 `postMergeSha256` 后移出至备份目录 `rolled-back-added/`（禁止使用整目录删除）。
