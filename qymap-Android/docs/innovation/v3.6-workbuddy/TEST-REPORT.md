# TEST-REPORT · v3.6 测试报告（全部真实执行结果，未伪造）

执行环境：Windows（win32），Node v22.23.4，工作区 C:/Users/fangs/Desktop/map。执行时间：2026-12-19。
能力状态声明：**JS 已运行**（本表全部用例）；**原生 Kotlin 仅静态检查（未编译）**；**云端路由仅语法/导入检查（未部署）**；**手表仅模拟**；**线上迁移未运行**。

## 一、模块测试（命令均在 qymap-Android 目录执行）

| 用例组 | 命令 | 用例 | 期望 | 实际 | 退出码 |
|---|---|---|---|---|---|
| v31 | `node scripts/lumina36/v31/import.test.mjs` | 31A | 截图文字含手机号与三名发言人：预览无号码、分人正确、可逐条修订 | PASS（手机号→[已脱敏手机号]，3 人分派，修订后提交） | 0 |
| v31 | 同上 | 31B | 拒绝/取消/OCR 缺失/离线：无隐式上传，手填仍可求解 | PASS（OCR capability_unconfigured→manual_text；未确认→permission_denied；无原图/音频引用） | 0 |
| v31 | 同上 | 31C | 预算 90 元与四点走：保留 9000 分团队上限与返程歧义 | PASS（budgetTotalFen=9000；歧义经追问 returnByMin=960 后引擎可求解） | 0 |
| v31 | 同上 | 31X/31Y | 取消与过期令牌回调丢弃；输入契约校验 | PASS | 0 |
| v32 | `node scripts/lumina36/v32/rooms.test.mjs` | 32A | 三客户端、私密预算、定向问题：他人原始响应与日志无私密字段，仅 C 可答 | PASS（主持人快照/公共事件/事件表审计均不含「三十」；B 越权回答→permission_denied） | 0 |
| v32 | 同上 | 32B | 并发改答、重复提交、乱序重连 | PASS（同 ID 同载荷幂等、异载荷 409 conflict；落后版本拒绝；游标超前 resync；增量无重复事件） | 0 |
| v32 | 同上 | 32C | 第五人、过期码、已离开成员 | PASS（满员 409、过期码 410 version_expired、离开后 403、关闭后拒绝） | 0 |
| v32 | 同上 | 32D | 离线草稿与后台轮询暂停 | PASS（后台 fetchCount=0；transport 如实标注 http-polling） | 0 |
| v33 | `node scripts/lumina36/v33/matrix.test.mjs` | 33A | A→B 601s / B→A 840s → 11/14 分钟；切换模式不复用错误缓存 | PASS（11/14；walk 未命中 drive 缓存） | 0 |
| v33 | 同上 | 33B | 绕行、过期、禁行、无障碍缺失 | PASS（禁行→unreachable 且不产生 minutes 边；缺边→unknown；stale 标记；人工修正仅单向；无障碍「待核实」） | 0 |
| v33 | 同上 | 33C | 远程未配置 + 路段契约 | PASS（capability_unconfigured；自环路段拒绝） | 0 |
| v34 | `node scripts/lumina36/v34/guardian.test.mjs` | 34A | 15:55 增加延误 23 分钟 → 16:18 返回，超时 18 分钟，重复事件无二次延误 | PASS（955→978；overtime=18；同 delayKey 不重复累计；预计值由路段累加得出） | 0 |
| v34 | 同上 | 34B | 建议生成后修改版本 → 旧建议不能发布；直接返程候选复验 | PASS（version_conflict/version_expired；direct_return hardCheck 通过） | 0 |
| v34 | 同上 | 34C | 预算 90 元 vs 候选 105 元；未知费用 | PASS（exceeded→infeasible 拒绝；unknown→missing_data 要求核对） | 0 |
| v34 | 同上 | 34D/34E/34F | 事件去重/乱序/过期；拒绝调整不改原线；状态机边界 | PASS | 0 |
| v35 | `node scripts/lumina36/v35/memory.test.mjs` | 35A | 旧偏好爬山 vs 本次禁爬山：硬限制优先；换成员不带入；冷启动不推断 | PASS（爬山建议被过滤并说明；成员 B/冷启动 0 建议） | 0 |
| v35 | 同上 | 35B | 同一地点两条矛盾营业信息 | PASS（conflicting + 不保证营业 + 备选/核实入口；单来源→unverified；双独立→recently_verified；>180 天→outdated；无来源→unknown） | 0 |
| v35 | 同上 | 35C/35D/35E | 敏感档案不自动建立；过期/清空/撤回；复盘卡与分享脱敏 | PASS（illness 自动建立→permission_denied；分享预览无真实姓名；账本未核实隐藏金额） | 0 |
| v36 | `node scripts/lumina36/v36/companion.test.mjs` | 36A | 模拟提醒、已读、建议、手机确认 | PASS（已读不改路线（ack 无需确认）；answer_select requiresPhoneConfirm=true；确认后仅一个新版本） | 0 |
| v36 | 同上 | 36B | 断连、过期、旧版本、解绑重放 | PASS（未连接拒绝；离线可重试错误；重连仅同步最新快照；过期→version_expired；旧版本静默丢弃无错误回执；解绑清队后重放拒绝） | 0 |
| v36 | 同上 | 36C | 协议禁发字段（chatText/budgetFen/paymentFen）+ 能力提示 | PASS（makeMessage 抛错拒绝；「设备能力未接入」文案） | 0 |

## 二、集成测试（`node scripts/lumina36/integration/e2e.test.mjs`，退出码 0）

| 用例 | 期望 | 实际 |
|---|---|---|
| E01 | 六模块串联：原始输入→定向问题→路网→延误→偏好建议→手表提醒→手机确认→新版本同步；来源为 fixture，不调用外网 | PASS v31→v32→v33→v34→v35→v36（978/超时 18；发布后房间 revision 前进；事件来源字段合规） |
| E02 | 断网、无 SDK、无账号：单机核心可用，外部能力准确显示未配置 | PASS（轮询 offline 可重试；OCR 缺失手动回退可走完；hub transportAvailable=false；记忆默认关；远程路网 unconfigured） |
| S01 | 六开关全关，重载旧草稿：旧入口可用、旧记录不丢、未发网络请求 | PASS（rc3 草稿 schemaVersion3 读取；networkCalls=0；无宿主能力如实缺失） |
| S02 | 连续开关三轮 + 旧回调晚到：无重复监听、无过期写入 | PASS（enabledKeys=0；取消后晚到识别回调被拒） |

## 三、接线检查（`node scripts/lumina36/check-wiring.mjs`）

当前结果：**除 W8b（TEST-REPORT/HANDOFF 两份文档在本次运行时尚在生成）外全部 PASS**；本文件与 HANDOFF.md 写入后复跑应为全 PASS（零失败）。注意：静态检查不能证明 Android 编译成功。

## 四、总回归（`node scripts/lumina36/run-all.mjs`）

在隔离临时树复跑旧 rc3 三脚本（避免覆盖旧报告）：
- legacy:cross-batch（A01–A05 独立校验器）：PASS（4/4，exit=0）
- legacy:controller：PASS（exit=0，报告写入隔离树 local-deliverables）
- legacy:experiments：PASS（exit=0）
- v31–v36 + integration 七个 job：全部 PASS（exit=0）
- 结论：本轮对公共引擎的唯一修改（总预算正则扩展「三个人」）未破坏 rc3 回归。旧结果仅防回归，不代表 rc4 暂存问题已解决。

## 五、未执行项（如实标注）

| 项 | 状态 |
|---|---|
| Gradle 编译 / APK | **未编译**（未安装 SDK/JDK） |
| Kotlin 原生适配器单元测试 | **未编译未运行**（仅静态存在性 + 桥名镜像检查） |
| 服务端 rooms 路由在线联调 | **未部署**（仅 Node 导入检查 + Memory 存储全流程测试） |
| 线上 D1 迁移 SQL | **未运行**（仅结构审查；临时库验证步骤见 MIGRATION.md） |
| 真机定位 / OCR / 语音 / 手表联调 / 双端网络 | **未执行** |
| AI 额度与匿名检查 | **未执行**（无密钥） |
