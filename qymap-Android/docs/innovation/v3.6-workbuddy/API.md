# API · Lumina 同行 v3.6 新增接口与调用面

所有字段名以本文件为定稿映射（02-接口与验收.md 的建议字段已按此实现）。禁止改动旧 interpret 请求格式。

## 一、服务端新增路由（functions/_lib/api.js → functions/_lib/lumina/rooms.js）

前缀沿用 `/api/lumina`。身份一律由 `authenticatedUser(request, env)` 从会话确定（`user:{id}`），绝不读取 body 中的角色。未登录 401，越权 403，版本冲突/满员 409，到期/关闭/过期邀请 410，非法输入 422，同 ID 异载荷 409（conflict）。统一错误体：`{ code, safeMessage, retryable }`。

| 方法与路径 | 输入 | 结果 |
|---|---|---|
| POST /api/lumina/rooms | `{ capacity(2..4), ttlHours(1..24), mutationId }` | `{ roomId, inviteCode, role:"host", memberId:"A", revision, expiresAt, nextCursor, privateModeEnabled }` |
| POST /api/lumina/rooms/join | `{ inviteCode(8位), mutationId }` | 本人身份 + 分角色脱敏快照 + nextCursor |
| GET /api/lumina/rooms/{id} | — | 分角色快照：他人仅 `hasInput` 状态；本人输入原文仅自己可见；定向问题选项仅目标成员可见 |
| GET /api/lumina/rooms/{id}/events?after=N | 上次有效游标 | `{ events[], nextCursor, revision }`；游标超前返回 `{ resync:true }` 要求重取快照 |
| POST /api/lumina/rooms/{id}/inputs | `{ memberId, input:{text, visibility:"public"\|"private", confirmed:true, consentScope}, baseRevision, mutationId }` | `{ revision, savedAt, memberId, nextCursor }` |
| POST /api/lumina/rooms/{id}/answers | `{ questionId, optionId \| selfText, baseRevision, mutationId }` | 仅目标成员可答（否则 403）；旧问题失效（410） |
| POST /api/lumina/rooms/{id}/questions | `{ question:{id, targetMemberId, prompt, options[2]{optionId,label,field,value}}, baseRevision, mutationId }` | 仅主持人；旧 open 问题批量失效 |
| POST /api/lumina/rooms/{id}/publish | `{ proposalId, proposal:{hardCheck:true, routeSpotIds[], reason}, baseRevision, mutationId }` | 仅主持人；hardCheck 必须为 true |
| POST /api/lumina/rooms/{id}/leave | `{ baseRevision, mutationId }` | 离开后快照/事件对该用户 403；禁止再加入 |
| POST /api/lumina/rooms/{id}/close | `{ baseRevision, mutationId }` | 仅主持人；关闭后全员 410 |

幂等：`mutationId` 以（房间、用户、动作）隔离；同 ID 同载荷返回原结果，同 ID 异载荷返回 `{code:"conflict"}` 409。

## 二、事件类型（room_events，写入时已脱敏）

`room_created / member_joined / input_submitted(仅摘要或 null) / question_opened(定向) / question_opened_public(公开摘要) / question_answered(仅字段与归属) / proposal_published(可公开摘要) / member_left / room_closed`。
visibility：`all | host | member:{id}`。公共事件不含私人预算、聊天原话、个人禁忌与详细拒绝原因。

## 三、端侧受控入口（lumina-v3-ui.js 新增，唯一合法路径）

| 方法 | 签名 | 语义 |
|---|---|---|
| submitExternalMembers | `(members:[{id,text}]) -> {ok}\|{ok:false,error}` | 1..4 人；重置 facts/questions/answers/decision/finalRoute；markInputDirty+saveDraft+render |
| getFinalRouteSnapshot | `() -> { route, ctx, verified, tripId, inputRevision } \| null` | 只读；守护模块据此提供「开始守护」 |

Host（shared/host.js）能力面：`snapshot/subscribe/unsubscribe/submitInput/requestParse/requestClarify/chooseOption/requestReplan(seqIds,ctx)/confirmProposal/verifyRoute/undoLastStep/projectToMainMap/getFinalRouteSnapshot/getCapabilities/dispose`。过期回调按 requestSeq 丢弃。

## 四、原生桥 op（白名单已注册，分发待接线）

`ext36PickImage(token)` / `ext36RecognizeText(token)` / `ext36StartSpeech(token, timeoutMs)` / `ext36CancelSpeech()` / `ext36MobilityEvent(payload)` / `ext36CompanionSend(payload)`。
JS 侧经 `window.QYLumina36Native`（受信 WebMessage 通道注入）调用；未注入时能力探测返回 unavailable，JS 层降级手动路径。参数限长、类型白名单、requestId 一次回调。

## 五、v3.6 手表消息协议（extensions/v36/protocol.js）

消息：`{ schemaVersion:1, messageId, type, tripId, revision, deviceId, createdAtMs, expiresAtMs, payload }`。
下行：`next_stop / depart_reminder / risk_summary / directed_question`；上行：`read_ack / snooze_reminder / answer_select / request_adjust`；另有传输层 `ack`（不等于用户同意）。
禁发 payload 字段：`chatText / budgetFen / budgetTotalFen / paymentFen / track / rawRoute`（校验器拒绝）。
上行 `request_adjust / answer_select` 到达手机后 `requiresPhoneConfirm=true`：路线变更必须回手机确认才产生新版本。
状态机：`disconnected → connecting → connected → offline / unbound`；解绑清队；重连仅同步最新快照。

## 六、统一错误码

`permission_denied(401/403) / capability_unconfigured(503 语义) / offline / version_conflict(409) / version_expired(410) / timeout / missing_data / infeasible / invalid_input(422) / rate_limited(429) / not_found(404) / conflict(409)`。
错误体不携带密钥或私人输入；`safeMessage` 面向用户展示。

## 七、路段与建议契约（02 文档定稿）

- 路段：`{ fromId, toId, mode:"walk"|"drive", minutes(0..1440 整数), meters(int|null), status: available|estimated|unknown|unreachable|stale, source, observedAt, validUntil }`，方向不可互换，禁自环。
- 建议：`{ proposalId, baseRevision, matrixVersion, reason, changes[], riskBefore, riskAfter, hardCheck:true, expiresAt }`；采纳前复验版本/硬约束/费用，过期不可采用。
- 事件：`{ schemaVersion, eventId, type, tripId, revision, occurredAt(UTC ISO), source: manual|local|fixture|provider, payload }`；行程时区 Asia/Shanghai。
