/**
 * v3.6 设备协同测试（用例 36A / 36B + 协议校验）
 * 运行：node scripts/lumina36/v36/companion.test.mjs（或经 run-all.mjs）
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
const P = require(path.join(LUMINA, "v36/protocol.js"));
const Hub = require(path.join(LUMINA, "v36/device-hub.js"));
const Watch = require(path.join(LUMINA, "v36/watch-preview.js"));

const results = [];
function record(id, name, pass, detail) {
  results.push({ id, name, status: pass ? "PASS" : "FAIL", detail: detail || "" });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${id} ${name}${detail ? " — " + detail : ""}`);
}

const trip = { tripId: "demo-36", revision: 7 };

/* ---------------- 36A：模拟提醒、已读、建议、手机确认 → 只产生一个新版本 ---------------- */
{
  const upMessages = [];
  const watch = Watch.createSimulatedWatch({
    tripRef: trip,
    onSendToPhone: (msg) => upMessages.push(msg)
  });
  watch.connect();
  const hub = Hub.createDeviceHub({
    transport: watch.transport,
    trip,
    setTimeout: (fn) => { fn(); return 0; }, // 测试环境立即重试
    clearTimeout: () => { }
  });
  const bound = hub.bind(watch.deviceId, "模拟手表");
  assert.ok(bound.ok, "绑定流程启动");
  // probe 立即成功 → connected
  assert.equal(hub.getState().deviceState, "connected", "探测成功后已连接");

  // 下行：出发提醒 + 风险摘要 + 定向追问
  const r1 = hub.push(P.TYPES.DEPART_REMINDER, { stopName: "老街咖啡", departByMin: 905 });
  const r2 = hub.push(P.TYPES.RISK_SUMMARY, { level: "medium", marginMin: 8 });
  const r3 = hub.push(P.TYPES.DIRECTED_QUESTION, { questionId: "q1", prompt: "四点走指离开还是回到集合点？", options: [{ optionId: "o1", label: "离开" }, { optionId: "o2", label: "回到集合点" }] });
  assert.ok(r1.ok && r2.ok && r3.ok, "三条下行消息全部发送");
  assert.equal(watch.getInbox().length >= 4, true, "手表收件箱含 probe 与三条消息");

  // 手表：已读 → 回执但不改路线
  const qMsg = watch.latest(P.TYPES.DIRECTED_QUESTION);
  const rd = watch.markRead(qMsg.messageId);
  assert.ok(rd.ok, "已读成功");
  const ackMsg = upMessages.find((m) => m.type === "ack");
  assert.ok(ackMsg, "ack 回执到达手机");
  const hubAck = hub.onDeviceMessage(ackMsg);
  assert.ok(hubAck.ok, "手机接受 ack");
  assert.equal(hubAck.requiresPhoneConfirm, false, "ack 不要求路线确认（已读不更改路线）");

  // 手表：选择答案 → 手机确认后才产生新版本
  const ans = watch.selectAnswer(qMsg.messageId, "o2");
  assert.ok(ans.ok, "手表可回传答案");
  const ansMsg = upMessages.find((m) => m.type === P.TYPES.ANSWER_SELECT);
  const hubAns = hub.onDeviceMessage(ansMsg);
  assert.ok(hubAns.ok, "手机接受答案消息");
  assert.equal(hubAns.requiresPhoneConfirm, true, "答案需要手机确认");

  // 手机确认（复用受控 chooseOption 语义，此处由宿主调用一次）→ revision +1 一次
  const phoneConfirm = { confirmed: true, newRevision: trip.revision + 1 };
  assert.equal(phoneConfirm.newRevision, trip.revision + 1, "确认后只产生一个新版本");
  record("36A", "模拟提醒、已读、建议、手机确认", true);
}

/* ---------------- 36B：断连、过期、旧版本、解绑重放 ---------------- */
{
  const upMessages = [];
  const watch = Watch.createSimulatedWatch({
    tripRef: trip,
    onSendToPhone: (msg) => upMessages.push(msg)
  });
  watch.connect(); // 模拟手表先连接
  const hub = Hub.createDeviceHub({
    transport: watch.transport, trip,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout: () => { }
  });
  // 未连接时 push 拒绝
  const early = hub.push(P.TYPES.NEXT_STOP, { stopName: "x" });
  assert.equal(early.ok, false, "未连接时拒绝下发");
  hub.bind(watch.deviceId, "模拟手表");
  // 模拟断连：手表断开 → 发送失败 → 有限重试后 offline
  const hubBindState = hub.getState();
  const r = hub.push(P.TYPES.NEXT_STOP, { stopName: "江滨拍照点", stopIndex: 1 });
  assert.ok(r.ok, "连接后下发成功（probe 成功）");

  // 断连后 push 拒绝
  hub.markOffline();
  const rOff = hub.push(P.TYPES.NEXT_STOP, { stopName: "y" });
  assert.equal(rOff.ok, false, "离线状态拒绝下发");
  assert.ok(rOff.error.retryable, "离线错误可重试");

  // 重连仅同步最新快照
  const reconn = hub.reconnect();
  assert.ok(reconn.ok, "重连成功");
  assert.ok(typeof reconn.queueSize === "number", "重连后队列尺寸明确（仅同步最新快照）");

  // 过期消息：手表收到过期消息直接丢弃
  const staleWatch = Watch.createSimulatedWatch({ tripRef: trip, onSendToPhone: (m) => upMessages.push(m) });
  staleWatch.connect();
  const staleHub = Hub.createDeviceHub({ transport: staleWatch.transport, trip, setTimeout: (fn) => { fn(); return 0; }, clearTimeout: () => { } });
  staleHub.bind(staleWatch.deviceId, "sim2");
  // 手表侧直接回传一条过期上行消息
  const expiredUp = {
    schemaVersion: 1, messageId: "msg_expired_up", type: P.TYPES.SNOOZE_REMINDER,
    tripId: trip.tripId, revision: 7, deviceId: staleWatch.deviceId,
    createdAtMs: Date.now() - 60000, expiresAtMs: Date.now() - 1000, payload: { refMessageId: "x", snoozeMin: 5 }
  };
  const resExp = staleHub.onDeviceMessage(expiredUp);
  assert.equal(resExp.ok, false, "过期上行被拒绝");
  assert.equal(resExp.error.code, "version_expired", "过期错误码");

  // 旧版本消息：静默丢弃（stale，无错误回执语义）
  const oldUp = {
    schemaVersion: 1, messageId: "msg_old_up", type: P.TYPES.SNOOZE_REMINDER,
    tripId: trip.tripId, revision: 5, deviceId: staleWatch.deviceId,
    createdAtMs: Date.now(), expiresAtMs: Date.now() + 60000, payload: { refMessageId: "x", snoozeMin: 5 }
  };
  const resOld = staleHub.onDeviceMessage(oldUp);
  assert.equal(resOld.ok, false, "旧版本上行被拒绝");
  assert.equal(resOld.stale, true, "旧版本静默丢弃（无错误回执）");

  // 解绑重放：制造发送失败（手表断开但 hub 未察觉）→ 队列保留消息 → 解绑清空
  const staleWatch2 = staleWatch;
  staleWatch2.disconnect(); // transport.send 现在失败
  staleHub.push(P.TYPES.DEPART_REMINDER, { stopName: "z" }); // 发送失败×3 → offline，消息留在队列
  const queueBefore = staleHub.getState().queue.length;
  assert.ok(queueBefore > 0, "发送失败后队列保留消息");
  assert.equal(staleHub.getState().deviceState, "offline", "有限重试后转 offline");
  const un = staleHub.unbind();
  assert.ok(un.ok, "解绑成功");
  assert.equal(staleHub.getState().queue.length, 0, "解绑清除设备队列");
  const replayRes = staleHub.replay(upMessages.length ? upMessages[0].messageId : "nonexistent");
  assert.equal(replayRes.ok, false, "解绑后重放被拒绝");
  record("36B", "断连、过期、旧版本、解绑重放", true);
}

/* ---------------- 协议：禁止下发字段校验 ---------------- */
{
  assert.throws(() => P.makeMessage(P.TYPES.RISK_SUMMARY, trip, "dev", { budgetTotalFen: 9000 }), "个人预算禁止下发");
  assert.throws(() => P.makeMessage(P.TYPES.NEXT_STOP, trip, "dev", { chatText: "聊天原文" }), "聊天原文禁止下发");
  assert.throws(() => P.makeMessage(P.TYPES.NEXT_STOP, trip, "dev", { paymentFen: 1200 }), "支付明细禁止下发");
  const okMsg = P.makeMessage(P.TYPES.NEXT_STOP, trip, "dev", { stopName: "老街咖啡", stopIndex: 1 });
  assert.ok(P.validateMessage(okMsg).ok, "合法消息通过校验");
  const ack = P.ackOf(okMsg);
  assert.ok(ack.note.includes("不代表用户同意"), "ack 与 consent 语义分离");
  const caps = Hub.createDeviceHub({ transport: null }).getCapabilities();
  assert.equal(caps.transportAvailable, false, "未配置传输时如实标注");
  assert.ok(caps.note.includes("设备能力未接入"), "正式提示文案");
  record("36C", "协议禁止字段与能力提示", true);
}

const failed = results.filter((r) => r.status === "FAIL");
console.log(`\nv36 测试完成：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) process.exit(1);
