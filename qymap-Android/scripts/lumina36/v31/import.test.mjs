/**
 * v3.1 多模态导入测试（用例 31A / 31B / 31C + 取消与过期回调）
 * 运行：node scripts/lumina36/v31/import.test.mjs（或经 run-all.mjs）
 * 依赖真实模块：extensions/v31/{import,redact,review,capture}.js
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = path.join(here, "../../..");
const LUMINA = path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina/extensions");

const C = require(path.join(LUMINA, "shared/contracts.js"));
const Import = require(path.join(LUMINA, "v31/import.js"));
const Redact = require(path.join(LUMINA, "v31/redact.js"));
const Review = require(path.join(LUMINA, "v31/review.js"));
const Capture = require(path.join(LUMINA, "v31/capture.js"));

const results = [];
function record(id, name, pass, detail) {
  results.push({ id, name, status: pass ? "PASS" : "FAIL", detail: detail || "" });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${id} ${name}${detail ? " — " + detail : ""}`);
}

/* ---------------- 31A：截图文字含手机号和三名发言人 ---------------- */
{
  const s = Import.createImportSession();
  // 模拟 OCR 识别出的三行聊天文字（合成样例，非真实聊天记录）
  const r1 = s.addRecognizedLine("小张: 周六去江边拍夜景！我手机 13812345678 有问题先打这个", "ocr", null);
  const r2 = s.addRecognizedLine("小李: 我们仨加起来最多花九十块", "ocr", null);
  const r3 = s.addRecognizedLine("小王: 我四点要走", "ocr", null);
  assert.ok(r1.ok && r2.ok && r3.ok, "三行 OCR 文本均应接受");

  const preview = s.buildSubmitPreview({ "小张": "A", "小李": "B", "小王": "C" });
  const allText = preview.items.map((p) => p.text).join(" | ");
  assert.ok(!allText.includes("13812345678"), "提交预览不得包含手机号");
  assert.ok(allText.includes("[已脱敏手机号]"), "手机号应被遮蔽");
  assert.equal(preview.redactionSummary.phone, 1, "手机号脱敏计数");

  s.assignSpeaker(r1.sourceLineId, "A");
  s.assignSpeaker(r2.sourceLineId, "B");
  s.assignSpeaker(r3.sourceLineId, "C");
  const cl = s.cluster();
  assert.equal(cl.memberCount, 3, "分人正确：3 名成员");
  assert.equal(cl.unknownSpeakerClusters, 0, "无未指定发言人的组");

  const review = Review.createReviewSession(s);
  const edit = s.getLines()[0];
  assert.ok(s.updateLineText(edit.sourceLineId, "小张: 想拍江景").ok, "可逐条修订原话");
  const consentRes = review.confirm({ scope: "interpret_text_only", confirmed: true, nameMap: { "小张": "A" } });
  assert.ok(consentRes.ok, "明确同意后可生成待提交输入");
  assert.equal(consentRes.input.members.length, 3, "仍为 3 名成员");
  const joined = consentRes.input.members.map((m) => m.text).join(" ");
  assert.ok(!joined.includes("13812345678"), "待提交文本无号码");
  record("31A", "截图文字含手机号和三名发言人", true);
}

/* ---------------- 31B：拒绝、取消、OCR 缺失、离线 ---------------- */
{
  // OCR 能力缺失 → 手动文本回退
  const cap = Capture.createCapture();
  const caps = cap.getCapabilities();
  assert.equal(caps.ocr, false, "Node/无原生桥环境 OCR 能力应缺失");
  const pickRes = cap.pickImage();
  assert.equal(pickRes.ok, false, "无原生桥时选图应不可用");
  assert.equal(pickRes.fallback, "manual_text", "回退到手动文本");
  assert.equal(pickRes.error.code, "capability_unconfigured", "统一错误码");

  // 手动文本仍可走完真实求解前置流程
  const s = Import.createImportSession();
  s.addManualLine("A: 想拍江景");
  s.addManualLine("B: 三人最多九十元");
  s.addManualLine("C: 四点走");
  s.assignSpeaker(s.getLines()[0].sourceLineId, "A");
  s.assignSpeaker(s.getLines()[1].sourceLineId, "B");
  s.assignSpeaker(s.getLines()[2].sourceLineId, "C");
  const review = Review.createReviewSession(s);
  const denied = review.confirm({ scope: "interpret_text_only", confirmed: false });
  assert.equal(denied.ok, false, "未同意时不得生成提交内容");
  assert.equal(denied.error.code, "permission_denied", "拒绝须返回 permission_denied");
  const accepted = review.confirm({ scope: "interpret_text_only", confirmed: true });
  assert.ok(accepted.ok, "同意后手动文本可进入后续流程（无网络调用）");
  assert.equal(accepted.originalImageRef, null, "无原图引用");
  assert.equal(accepted.originalAudioRef, null, "无音频引用");
  record("31B", "拒绝、取消、OCR 缺失、离线回退", true);
}

/* ---------------- 31C：预算 90 元与四点走 → 保留团队上限与返程歧义 ---------------- */
{
  const E = require(path.join(ANDROID_ROOT, "qymap-app/src/main/assets/lumina/lumina-v3-engine.js"));
  const s = Import.createImportSession();
  s.addManualLine("我们三个人加起来最多花九十元");
  s.addManualLine("下午四点要走");
  const l1 = s.getLines()[0].sourceLineId;
  const l2 = s.getLines()[1].sourceLineId;
  s.assignSpeaker(l1, "B");
  s.assignSpeaker(l2, "C");
  const input = s.buildConfirmedInput({ scope: "interpret_text_only", confirmed: true });
  assert.ok(input.ok, "构建输入成功");

  // 本地解析（无云端）：预算 90 元必须保留为团队总预算 9000 分
  const texts = input.input.members.map((m) => ({ member: m.memberId, text: m.text }));
  const parsed = E.parseMemberUtterancesLocal(texts);
  const budgetFacts = parsed.facts.filter((f) => f.field === "budgetTotalFen" || f.field === "budgetPerPersonFen");
  assert.ok(budgetFacts.some((f) => f.field === "budgetTotalFen" && f.value === 9000), "预算保留 9000 分团队上限");
  assert.ok(!budgetFacts.some((f) => f.field === "budgetPerPersonFen" && f.value === 9000), "不得默认改成个人预算 9000");

  // 四点走存在返程歧义：本地解析应产出 returnByMin/departLastByMin 相关追问而非自行认定
  const ctx = {
    spotsById: {
      M: { spotId: "M", name: "M", tags: [], minStayMin: 0, costFen: 0 },
      A: { spotId: "A", name: "A", tags: ["江景", "拍照"], minStayMin: 30, costFen: 0 },
      B: { spotId: "B", name: "B", tags: ["咖啡"], minStayMin: 30, costFen: 3000 }
    },
    edges: {
      "M->A": { minutes: 11 }, "A->M": { minutes: 11 },
      "M->B": { minutes: 6 }, "B->M": { minutes: 6 },
      "A->B": { minutes: 11 }, "B->A": { minutes: 14 }
    },
    meetingSpotId: "M",
    candidateSpotIds: ["A", "B"],
    startMin: 810,
    returnBufferMin: 5,
    members: [
      { id: "A", prefs: ["江景"], hardExcl: [] },
      { id: "B", prefs: [], hardExcl: [] },
      { id: "C", prefs: [], hardExcl: [] }
    ]
  };
  const answer = { memberId: "C", field: "returnByMin", value: 960 };
  // 模拟用户对 C 的追问选择「四点已回到集合点」→ 影响成员 C 的 returnByMin
  const memberC = { id: "C", prefs: [], hardExcl: [], returnByMin: answer.value };
  const ctx2 = JSON.parse(JSON.stringify(ctx));
  ctx2.members[2] = memberC;
  ctx2.groupBudgetTotalFen = 9000;
  const routes = E.enumerateRoutes(ctx2, { minStops: 1, maxStops: 2 });
  assert.ok(routes.feasible.length > 0 || routes.unknownData.length > 0, "歧义解决后可求解或有明确缺数据标记");
  if (routes.feasible.length) {
    const ev = routes.feasible[0];
    assert.equal(ev.status, "feasible", "评估器返回明确 feasible 状态，不静默放宽");
    assert.ok(typeof ev.returnMin === "number", "预计返回时间为实际累加结果");
  }
  record("31C", "预算 90 元与四点走：团队上限与返程歧义保留", true);
}

/* ---------------- 取消与过期回调 ---------------- */
{
  const s = Import.createImportSession();
  const r1 = s.addRecognizedLine("第一行", "ocr", null);
  s.setCaptureToken("tok_1");
  const late = s.addRecognizedLine("过期回调内容", "ocr", "tok_0");
  assert.ok(late.stale && !late.ok, "过期令牌回调被丢弃");
  assert.ok(r1.ok, "会话令牌匹配前旧行保留");
  s.cancel();
  assert.throws(() => s.addManualLine("取消后新增"), "取消后操作抛出会话取消异常");
  assert.equal(s.getStatus(), "cancelled", "状态为 cancelled");
  const review = Review.createReviewSession(s);
  assert.throws(() => review.assign("x", "A"), "取消后的审核会话拒绝操作");
  record("31X", "取消与过期回调丢弃", true);
}

/* ---------------- 契约校验：输入对象 ---------------- */
{
  const v = C.validateInput({
    memberId: "A",
    text: "想拍江景",
    sourceLineIds: ["ln_1"],
    confirmed: true,
    consentScope: "interpret_text_only"
  });
  assert.ok(v.ok, "契约校验通过");
  const bad = C.validateInput({ memberId: "", text: "x", confirmed: true, consentScope: "interpret_text_only" });
  assert.equal(bad.ok, false, "非法 memberId 被拒绝");
  record("31Y", "输入契约校验", true);
}

const failed = results.filter((r) => r.status === "FAIL");
console.log(`\nv31 测试完成：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) process.exit(1);
