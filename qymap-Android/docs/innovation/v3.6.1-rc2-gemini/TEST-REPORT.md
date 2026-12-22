# 清远社区共享地图 · Lumina 同行 v3.6.1-rc2 测试与专项报告

## 一、修复前后对照测试总表

| 编号 | 场景 | 修复前真实结果（`pre-fix-repro.log`） | 修复后真实结果（`run-all-post-fix.log`） | 验证层级 |
| --- | --- | --- | --- | --- |
| L01 | 取消完成后再确认同一站（105元不翻倍为210元）+ 同 ID 改载荷拒绝 | **FAIL**：生成 `v_trip_default_s_cafe_2`，重复记账 | **PASS**：稳定复用 `visitId`，交易数恒为 1，已付恒为 10500 分；同 `paymentId` 改金额被拒绝 | Node + 独立账本核对器 |
| L02 | 3 人 300 分分 3 次各退 100 分全员归零 + 精确小数转分 | **FAIL**：成员 A 净支出出现 `-2` 分 | **PASS**：剩余份额最大余数分配，全员净额 `{A:0, B:0, C:0}`；`"19.99" -> 1999` | Node + 独立账本核对器 |
| L03 | 重复到访同一 `spotId`（V1 实付 105 + V2 计划 105 vs 150 上限） | **FAIL**：误按 `paidBySpotId` 抵扣，返回 `feasible` | **PASS**：按 `visitId` 独立核算，总计 21000 > 15000 拦截 `group_budget_exceeded`；移除 V2 保留 10500 | Node + 独立账本核对器 |
| L04 | 98 元优惠结清 vs 40 元部分支付（报价 105 元） | **FAIL**：98 元结清仍补算 7 元差额导致误拦截 | **PASS**：`settled` 剩余 0（总计 9800）；`still_owed` 剩余 6500（总计 10500） | Node 引擎 |
| L05 | 存储写入失败时完成站点与账本完整回滚 | **FAIL**：撤销历史残留 1 条（`1 !== 0`） | **PASS**：`completedStops`/`expenseLedger`/`ledgerRevision`/`progressRevision`/`history` 全部零漂移 | Node 真实控制器 |
| A01 | 存储写入失败时采纳守护建议回滚 + 恢复后同 ID 重试 | **FAIL**：`adoptGuardianProposal` 仍返回 `ok=true` | **PASS**：返回 `storage_failed`，版本号/路线/历史/通知/已采纳 ID 全回滚；恢复存储后重试成功 | Node 真实控制器 |
| A02 | 基准算例（14:00→15:50→+23m=16:13→缩短停留30/20=15:48）+ 重启一致性 + 单向边 12→29=+17m | **FAIL**：初始返程误算为 `915` 而非 `950` | **PASS**：预览 = 正式 = 重启 = `948 (15:48)`，固有 `minStayMin` 未被修改；单向边净增准确 17 分钟且反向边不变 | Node 真实控制器 + `v34/proposal.js` |
| A03 | 预算/账本/路网边/进度/切换行程/过期 6 类失效拦截 | **FAIL**：预算变更后旧建议仍被采纳 | **PASS**：6 类触发条件全部返回 `ok=false`（`version_conflict` / `version_expired`） | Node 真实控制器 |
| R01 | 多人提交→汇总→只问一句→定向追问→回答→重算→权威快照双端一致 + 私密模式提示不泄漏 | 新增 | **PASS**：非目标成员 403；私密文本绝不泄漏并标出 `privateBlockedMembers`；双端站序/停留/返程/版本严格一致 | Node + 真实 `rooms.js` |
| R02 | 断网持久化队列（重启恢复/丢响应按原 `mutationId` 幂等重放/409/401/切号隔离） | 新增 | **PASS**：重启与丢响应均按同一 `mutationId` 幂等完成（事件仅 1 条）；切号隔离为 0；409 拉新快照标 conflict；401 停同步 | Node + 真实 `v32/client.js` & `sync.js` |
| R03 | 并发容量上限 2 + 写到一半故障原子回滚 + 非主持人发布 403 | 新增 | **PASS**：并发加入严格守恒人数 <= 2；`events.append` 注入故障后房间版本/输入/事件全部回滚 | Node + 真实 `room-store.js` |
| M01 | v31 脱敏导入/取消防晚到→真实求解 + v33 禁用边绝不回退直线 | 新增 | **PASS**：手机号脱敏，解析出预算 9000 与禁忌「爬山」；取消后晚到抛错；禁用边返回 `unreachable`/`missing_edge` | Node 六模块联动 |
| M02 | v35 不同账号记忆隔离 + 硬禁忌压过历史偏好 + 双快照真实复盘 | 新增 | **PASS**：账号 B 不可见账号 A；硬禁忌过滤冲突记忆；单快照拒绝编造收益，双快照精准计算 `-22` 分钟变化 | Node 六模块联动 |
| M03 | v36 手表回答接入手机真实 `chooseOption`（绑定/成员/版本/已读不改线/手机确认） | 新增 | **PASS**：`ack` 不改线；错成员 403；未确认停在 `pendingPhoneConfirm`；手机确认后真实推进至 `result` | Node + 真实 `lumina-v3-ui.js` |

## 二、费用账本专项报告

1. **稳定访问与幂等体系**：正式路线落地时为站点分配稳定 `visitId`；已产生支付交易的访问在取消完成后保留该 `visitId`，再次确认默认复用既有支付（不再把 105 元翻倍为 210 元）；从未付款的访问取消完成后释放其 `visitId`，再次访问生成新 `visitId`（同时满足 `L01` 与历史 `B03-6`）。同一 `paymentId` / `refundId` 仅在载荷摘要完全一致时幂等命中，更改金额、付款人或分摊比例一律拒绝。
2. **剩余可退比例退款算法**：`addLedgerRefund` 按每名成员对原支付的剩余可退份额 `remainingByMember[mid]` 使用最大余数法（受 `cap` 严格封顶）分配退款，全额退清时精确归零，自定义逐人退款超额立即拦截；经独立账本核对器验证，任意次部分退款均无负净额。
3. **彻底消除 `paidBySpotId` 跨访问误抵扣**：`evaluateRoute` 全面改为按 `visitId` 匹配 `paidByVisitId` 与 `settledByVisitId`（`paidBySpotId` 仅保留作展示摘要），重复到访同一地点按独立预算计费；同时清晰区分优惠结清（`settlementMode = "settled"`）与部分支付（`still_owed`）。
4. **金额精度与原子持久化**：新增 `parseYuanToFenStrict` 字符串十进制精确转分，杜绝浮点误差；所有账本与进度写操作先拍完整状态快照再执行 `saveDraft(true)`，任意存储异常整批回滚（含 `history`、`ledgerRevision`、`progressRevision`）。

## 三、六模块真实数据联动报告

- **v31 多模态输入**：新增 `com.google.mlkit:text-recognition-chinese:16.0.1` 与 `androidx.exifinterface:exifinterface:1.4.2`，实现 `MlKitChineseOcrAdapter`（100% 端侧本地推理，绝不上传原图）+ `OcrInputPreparer` EXIF 方向修正 + `MainActivity` 临时 URI 用后即清与 `cancelOcr(token)` 取消接线；`boot.js` 消费 `ocr_done` 与 `speech_final` 后进入人工核对与脱敏再送入原有解析器。
- **v32 多人同行房间**：后端 `room-store.js` 实现串行原子事务队列 `runAtomic`（等价 SQLite `BEGIN IMMEDIATE`），`rooms.js` 输出脱敏权威路线快照并显式标出 `privateBlockedMembers`；客户端 `v32/sync.js` 与 `client.js` 实现按账号隔离的持久化待同步队列与丢响应按原 `mutationId` 幂等重放。
- **v33 道路时间矩阵**：`matrix.js` 增加 `setBannedEdge` / `clearBannedEdge` 与按提供方来源隔离缓存，禁用或缺失有向边绝不回退直线估算；`lumina-v3-ui.js` 同步对自定义/真实路网应用有向人工覆盖，反向边不受影响。
- **v34 一路守护与正式行程闭环**：`v34/proposal.js` 与 `lumina-v3-ui.js#adoptGuardianProposal` 共用 `E.evaluateTripCandidate`，携带完整 6 维版本向量（`tripId`、`baseRevision`、`inputRevision`、`matrixVersion`、`ledgerRevision`、`progressRevision`），落盘成功后再联动通知地图、房间、复盘与设备。
- **v35 个性化记忆与真实复盘**：新增 `extensions/v35/review.js`（已注册至 `assets/lumina/index.html` 且经 `WebSecurityPolicy` 校验），按账号隔离存储初始/最终真实快照，仅在双快照齐备时计算真实差值，绝不编造收益。
- **v36 设备协同**：`device-hub.js` 新增 `bindMember` 与 `submitWatchAnswerToPhone`，校验绑定设备、目标成员、行程与版本；已读 `ack` 绝不改线，有效回答必须经手机确认后进入真实 `chooseOption`。

## 四、Android 编译、单测、Lint 与 APK 核验结果

| 检查项 | 命令 | 实际退出码 | 结果 |
| --- | --- | --- | --- |
| 后端语法校验 | `node --check ../functions/_lib/{api.js,lumina/rooms.js,lumina/room-store.js}` | `0` | **通过** |
| 模块接线审计 | `node scripts/lumina36/check-wiring.mjs` | `0` | **通过**（28 项扩展资源齐全） |
| Node 全量测试总入口 | `node scripts/lumina36/run-all.mjs` | `0` | **通过（14/14 套件全绿）** |
| Web 静态资源审计 | `node scripts/verify-web-assets.mjs` | `0` | **通过（70/70）** |
| Android JVM 单元测试 | `.\gradlew.bat :qymap-app:testDebugUnitTest` | `0` | **通过（21/21，0 failures）** |
| Debug APK 构建 | `.\gradlew.bat :qymap-app:assembleDebug` | `0` | **通过**（`3.6.1-rc2` / `versionCode 28`） |
| AndroidTest APK 构建 | `.\gradlew.bat :qymap-app:assembleDebugAndroidTest` | `0` | **通过**（含新增 `LuminaRc2UiInstrumentedTest`） |
| Debug / Release Lint | `.\gradlew.bat :qymap-app:lintDebug :qymap-app:lintRelease` | `0` | **通过（0 Errors）** |
| APK 包内资源核对 | Zip 目录扫描（`apk-bundled-check.txt`） | `0` | **通过**（28 项扩展脚本 + 4 ABI `libmlkit_google_ocr_pipeline.so` 均已打入） |
| 真机 Instrumentation 测试 | `.\gradlew.bat :qymap-app:connectedDebugAndroidTest` | 未执行 | **待真机验证**（当前 `adb devices -l` 无已连接设备） |
| 真机 OCR / 语音 / 双设备房间 / D1 线上部署 | 人工实测 | 未执行 | **待真机验证**（未擅自部署生产，待用户配合分步实测） |
