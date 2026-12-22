# Lumina 同行 v3.0.1 核心整改与验收进度

- **当前版本**：`3.0.1-rc1`（`versionCode = 24`，候选版；因真实云端大模型尚未部署至隔离/线上 `/api/lumina/interpret`，严格按诚实性原则保持 `rc1`，待部署与真机联调后升级为 `3.0.1`）
- **更新时间**：2026-12-19

| 阶段 | 任务内容 | 状态 | 实测证据 |
|---|---|---|---|
| B0 | 复现 5 项核心缺陷并探测线上 `/api/lumina/interpret` | 通过 | 复现团队预算丢失、15:00 被 16:00 覆盖、`-1/9999` 选项放行、16:00 解析缺失；实测线上返回 `404`（未部署），本地无 `.dev.vars` |
| A1 / A2 | Bearer 鉴权链路修复 + 双端统一字段/数值/证据契约 | 通过 | `lumina-v3-ui.js` 同源读取 `qingyuan-auth-token` 并发送 `Authorization: Bearer`（`redirect: "error"`）；`functions/_lib/api.js` 严格校验整数分钟/分/唯一 ID/语义不同选项；A01-A05 模拟契约测试全通过 |
| D1 / D2 / D3 | 团队总预算/共享/已花费用、单调硬约束合并、多轮追问闭环、未知费用不默认 0 元 | 通过 | `test-lumina-v301-regression.mjs` 13/13 通过；`test-lumina-v3-engine.mjs` 10/10 通过；设备端多轮控制器+撤销测试通过 |
| A3 | 真实云端大模型端到端联调 | **通过** | 已通过纯净 `dist-web` 部署至 `https://qymap.pages.dev`；真实调用 `deepseek-flash`（`requestId: lumina_a3_real_1797662540749`，`providerResponseId: e0aa701d-5a22-43cb-bbbc-196e109b7c3d`）HTTP 200（3502ms），4 条事实 + 1 条二义追问 100% 命中且 `rejectedCount=0` |
| E | 独立校验器 + 20 组公平三组多轮对照 + 30 条中文语义评测 | 通过 | `run-v301-experiments.mjs`：全问 3.00 → 顺序 1.80 → 只问一句 0.90 题，独立校验 0 违规，效用损失 0，P95=22.07ms；30 条中文 P=97.3%、R=94.7% |
| 构建与交付 | 升级 `3.0.1-rc1`（`versionCode 24`）、全量构建/单测/Lint/设备测试与文档 | 通过 | Web 审计 70/70、JVM 单测 15/15、设备测试 11/11、Lint 0 Errors、`aapt2` 核验通过 |
