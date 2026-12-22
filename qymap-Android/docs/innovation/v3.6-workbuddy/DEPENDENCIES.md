# DEPENDENCIES · v3.6 外部依赖与待核实清单

原则：所有外部能力实现为适配边界 + 明确降级 + 隔离模拟测试；未配置返回 unavailable，不伪造成功。本表由集成人（WorkBuddy）登记，后续操作者按「后续操作」列执行。

## A. 已实现但未接通真实服务

| # | 能力 | 状态 | 缺失行为（当前实现） | 需核实的版本 / 配置变量名 | 后续操作者 |
|---|---|---|---|---|---|
| A1 | OCR（随手一发 · 图片文字识别） | 适配边界完成，默认 UnavailableOcrAdapter | 能力探测返回 capability_unconfigured；UI 提示改手动粘贴文本（真实流程可走通） | 待核实：兼容的本地 OCR SDK（如 ML Kit 中文识别 16.x+）及授权条款；依赖需集中登记进 gradle | 负责人 |
| A2 | 语音识别（随手一发） | SystemSpeechAdapter 已实现（基于 android.speech），默认不可用时降级 | 拒权→permission_denied；服务缺失→service_missing；超时→timeout；界面说明可能联网 | 待核实：目标设备 SpeechRecognizer 可用性、RECORD_AUDIO 权限弹窗文案合规 | 负责人 |
| A3 | 云端 AI（/api/lumina/interpret） | 复用现有实现，未改动 | 未配置 env.AI_API_URL / env.AI_API_KEY 时 503 | 变量名沿用现有：AI_API_URL、AI_API_KEY、AI_MODEL | 负责人 |
| A4 | 路网服务（真实可达 · 道路耗时） | createRemoteRouteProvider 骨架 + fixture + 手动录入 | 未配置时永不发在线请求；fixture 显式标记模拟 | 待核实：服务商与接口文档（先核实再实现响应映射；客户端不持有 Web 服务 Key，须走服务端代理） | 负责人 |
| A5 | 手表传输（设备协同） | CompanionTransport 接口 + UnavailableCompanionTransport | 未配置真实设备显示「设备能力未接入」；开发模式用模拟手表 | 待核实：设备型号、OPPO SDK 名称/版本、是否支持 Wear OS、配对与权限清单（见 HANDOFF §B） | 负责人 |
| A6 | 房间服务端存储 | createD1RoomStore 已实现，未连接线上 D1 | 本地测试用 MemoryRoomStore；未运行线上迁移 | 变量名沿用现有：D1 绑定 env.DB（wrangler.toml） | 负责人 |

## B. 环境与配置变量名（示例见 .dev.vars.example / wrangler.example.toml，本工作区不含真实值）

- 既有（沿用）：`AI_API_URL`、`AI_API_KEY`、`AI_MODEL`、D1 绑定 `DB`。
- 新增需求：无新增必须变量。v3.6 全部新增能力在无新变量时按上表降级。
- 私密模式（房间服务端纯求解内核）当前**禁用**：需在可信服务端部署与端侧同源的求解内核后，设置 `room.privateModeEnabled=true` 才启用；此前 UI 说明原因。

## C. 依赖登记（JS 侧零新依赖）

- 端侧扩展层：无任何新 npm/CDN 依赖；全部为项目内 UMD 模块，Node 可直接 require，浏览器挂 `window.Lumina36`。
- 服务端 rooms.js：零依赖（版本比较与 ID 生成内联实现，语义与端侧 contracts.js 一致，由 check-wiring W9 向量校验）。
- Kotlin 适配器：未引入任何第三方库（MediaPicker 使用 androidx.activity.result.PickVisualMedia，属项目既有 AndroidX 栈；SpeechRecognizer 为平台 API）。接入 OCR SDK 时在此表 A1 行登记坐标与版本。

## D. 明确禁止项（本轮已遵守）

- 不虚构高德接口、API Key、公交实时数据或在线成功；
- 不在 APK 或网页放模型供应商密钥；
- 不默认启用模拟结果（fixture 仅测试与显式演示，UI 有显著【模拟数据】横幅）；
- 不用文件名猜图片内容；不从网页读任意本机路径。
