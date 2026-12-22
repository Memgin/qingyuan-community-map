# Lumina 同行 v3.0.1-rc2 整改执行进度

> 更新时间：2026-12-19 15:20  
> 当前版本：`versionName = "3.0.1-rc2"`，`versionCode = 25`（已通过 `aapt2` 验证）  
> 目标设备：`Medium_Phone_API_37.0` (`emulator-5554`, Android 17 / API 37)

| 阶段 | 内容 | 状态 | 验证证据 |
|---|---|---|---|
| G0 | 读取 rc2 整改任务书与基线保护 | **已完成** | `docs/innovation/v3.0.1-rc2/01-整改与回退.md` |
| G1 | 修复第 4+ 延后问题漏检、关键 `missing` 阻断、跳过≠取消约束、改答/撤销全量重算 | **已完成** | `scripts/test-lumina-rc2-controller.mjs` (C01–C06 全部通过) |
| G2 | 建立统一整数分费用账本（已花/剩余/累计守恒、精确分摊、单人超支拦截、草稿持久化） | **已完成** | `scripts/test-lumina-rc2-controller.mjs` (B01–B05 全部通过) |
| G3-A | 严格 AI 请求生命周期（`requestId` 严格相等、防重入、28s 超时、旧响应废弃、动态时间复用） | **已完成** | `scripts/test-lumina-rc2-controller.mjs` (A01–A05 全部通过) |
| G3-B | **Android 实际页面人工登录 → 云端 DeepSeek-Flash 真实调用 → 同 `requestId` 串联路线决策** | **已完成** | `AI-Evidence/real/android-ui-real-deepseek-e2e.json` (`lumina_1797664584682_2`) + 6 张实机截图 |
| G4 | 全量 Node 测试 + 24 组对照实验 + Gradle 构建/单测/Lint/`connectedDebugAndroidTest` + 交付物归档 | **已完成** | `local-deliverables/v3.0.1-rc2/` |
| 30条真实AI评测 | 30 条真实模型中文语义质量评测 | **待额度授权** | 未在未授权下自动消耗大量付费模型额度 |
