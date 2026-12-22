# 03-Android 真实 AI 端到端联调

## 一、联调结论：**已通过（真实 Android UI → Cloudflare Pages → DeepSeek-Flash 端到端打通）**

- **测试安装包**：`清远社区共享地图-v3.0.1-rc2-debug.apk`（`versionName = "3.0.1-rc2"`, `versionCode = 25`, SHA-256: `15227BF5C462C9266F9483222E258CD572B39C7CC9021DBC1DF9D27CA4199ED7`）
- **测试设备**：`Medium_Phone_API_37.0` (`emulator-5554`, Android 17 / API 37)
- **登录方式**：由用户本人在 Android 应用首页左上角手动完成真实登录（未注入 `localStorage` Token，未绕过鉴权）
- **真实证据文件**：`local-deliverables/v3.0.1-rc2/AI-Evidence/real/android-ui-real-deepseek-e2e.json`（与 `mock/`、`replay/` 严格隔离）

## 二、同 `requestId` 完整端到端调用链路记录

### 1. 首次调用（真实捕获上游截断并安全降级）
- `requestId`: `lumina_1797664533496_1`
- 实际表现：Cloudflare 后端成功鉴权并请求上游模型，因模型输出截断返回错误；客户端**未伪造 `"cloud"`**，自动标记为「本地规则」并展示 `云端模型输出被截断，已回退本地规则`。
- 截图：`local-deliverables/v3.0.1-rc2/Screenshots/03a-real-ai-truncated-fallback.png`

### 2. 第二次调用（真实 DeepSeek-Flash HTTP 200 通过证据校验）
- `requestId`: **`lumina_1797664584682_2`**
- `model`: **`deepseek-flash`**
- `providerResponseId`: **`0c4f635b-c5ab-4899-931f-af56fab972a0`**
- `AI调用次数`: `2`
- 真实提取并通过原文证据校验的 4 条条件 + 1 条歧义追问：
  1. `硬限制 A · returnByMin=975`（`「我最迟得在下午四点一刻赶回集合的地方」`）
  2. `硬限制 B · budgetTotalFen=9000`（`「我们仨加起来最多花九十块」`）
  3. `软偏好 C · lowWalking=true`（`「最好少走」`）
  4. `硬限制 C · excludedTag=爬山`（`「绝对不爬山」`）
  5. 歧义问题（成员 C）：`你说“四点要走”，是指下午四点（16:00）最晚离开活动地点，还是最晚在16:00前返回集合地点？`
- 截图：`local-deliverables/v3.0.1-rc2/Screenshots/03-real-ai-review.png`

### 3. 同一 `requestId` 串联路线决策（零重复调用付费模型）
1. **保留 ¥90 总预算对线上真实社区点位（费用待核实）求解**：  
   系统严格拒绝将未知费用默认按 ¥0 处理，如实返回 `⚠️ 数据不足，暂无法判断（存在费用待核实的地点，无法验证团队总预算上限 ¥90）`（截图：`04-real-ai-insufficient-data-honest-block.png`）。
2. **手动删除预算上限进行线上点位时间决策（`AI调用次数` 保持为 `2`）**：
   - `13:45` 出发：返回 `❌ 当前条件下暂无可行路线（预计 16:21 返回集合点，超过 16:15 超时 6 分钟）`。
   - 切换为 `13:30` 出发（复用同一 `requestId: lumina_1797664584682_2`，**未重新调用 AI**）：端侧 655ms 触发「只问这一句」追问成员 C——方案 A（`16:00 离开最后一站`）给出 `和秧合社 → 燃野烤肉(杨巢围店)`（返回 `16:04`、余量 `11分`），方案 B（`16:00 已回到集合点`）为 `无可行路线`（截图：`05-real-ai-ask-one-question.png`）。
   - 选择方案 A：生成最终路线与路线图，账本诚实展示 `已花 ¥0 · 剩余预计 待核实 · 累计 待核实`（截图：`06-real-ai-final-route.png`）。
