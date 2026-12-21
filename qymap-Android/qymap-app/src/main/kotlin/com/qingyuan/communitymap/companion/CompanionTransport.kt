package com.qingyuan.communitymap.companion

import java.util.concurrent.atomic.AtomicInteger

/**
 * v3.6 companion 消息模型（手机 ↔ 手表协议，原生侧镜像）。
 * 协议权威定义在网页层 extensions/v36/protocol.js；本文件为原生桥接侧的
 * 类型安全镜像，字段语义与 JS 版一一对应。
 *
 * 边界：
 * - 手机为权威数据源；手表回传只作请求，路线变更必须回手机确认；
 * - 禁止下发聊天原文、个人预算、完整坐标轨迹、支付明细（见 ForbiddenFields）；
 * - 消息字段本身不能证明身份——身份由受信已配对通道提供。
 */
object CompanionProtocol {
    const val SCHEMA_VERSION = 1

    object Type {
        // 下行（手机 → 手表）
        const val NEXT_STOP = "next_stop"
        const val DEPART_REMINDER = "depart_reminder"
        const val RISK_SUMMARY = "risk_summary"
        const val DIRECTED_QUESTION = "directed_question"
        // 上行（手表 → 手机）
        const val READ_ACK = "read_ack"
        const val SNOOZE_REMINDER = "snooze_reminder"
        const val ANSWER_SELECT = "answer_select"
        const val REQUEST_ADJUST = "request_adjust"
        const val TRANSPORT_ACK = "ack" // 传输层回执：不代表用户同意
    }

    object DeviceState {
        const val DISCONNECTED = "disconnected"
        const val CONNECTING = "connecting"
        const val CONNECTED = "connected"
        const val OFFLINE = "offline"
        const val UNBOUND = "unbound"
    }

    /** 禁止下发的 payload 字段（与 JS 侧 FORBIDDEN_PAYLOAD_KEYS 一致） */
    val FORBIDDEN_FIELDS = setOf("chatText", "budgetFen", "budgetTotalFen", "paymentFen", "track", "rawRoute")
}

data class CompanionMessage(
    val messageId: String,
    val type: String,
    val tripId: String,
    val revision: Int,
    val deviceId: String,
    val createdAtMs: Long,
    val expiresAtMs: Long,
    val payloadJson: String
) {
    fun isExpired(nowMs: Long): Boolean = expiresAtMs <= nowMs

    fun isUpstream(): Boolean = type in setOf(
        CompanionProtocol.Type.READ_ACK,
        CompanionProtocol.Type.SNOOZE_REMINDER,
        CompanionProtocol.Type.ANSWER_SELECT,
        CompanionProtocol.Type.REQUEST_ADJUST
    )

    /** 上行内容是否需要手机确认后才能产生新版本 */
    fun requiresPhoneConfirm(): Boolean = type == CompanionProtocol.Type.REQUEST_ADJUST ||
        type == CompanionProtocol.Type.ANSWER_SELECT
}

/**
 * 传输接口：实际传输须由受信已配对通道（厂商 SDK / 系统配对连接）提供身份。
 * 本工作区未确认设备型号与 OPPO SDK 版本，不假定所有 OPPO 手表支持 Wear OS，
 * 不建立虚假厂商依赖。默认实现为「不可用适配器」。
 */
interface CompanionTransport {
    /** 通道是否就绪（已配对 + 已授权 + 传输层可用） */
    fun isAvailable(): Boolean

    /** 发送下行消息；onResult 只回传 ok/reason，不回传敏感内容 */
    fun send(message: CompanionMessage, onResult: (ok: Boolean, reason: String?) -> Unit)

    /** 上行监听；实现方必须对消息做来源设备校验后再回调 */
    fun setUpstreamListener(listener: (CompanionMessage) -> Unit)

    fun close()
}

/** 能力未接入时的默认实现：永远不可用，不伪造收发成功。 */
class UnavailableCompanionTransport : CompanionTransport {
    override fun isAvailable(): Boolean = false
    override fun send(message: CompanionMessage, onResult: (Boolean, String?) -> Unit) {
        onResult(false, "capability_unconfigured")
    }
    override fun setUpstreamListener(listener: (CompanionMessage) -> Unit) { /* 无通道 */ }
    override fun close() { /* 无资源 */ }
}

/**
 * 手机侧消息队列管理：有限重试、重复去重、过期丢弃、解绑清队。
 * 与 JS 侧 device-hub.js 行为一致（镜像实现，供原生直连场景使用）。
 */
class CompanionQueue(
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val maxRetry: Int = 3
) {
    private val queue = ArrayDeque<CompanionMessage>()
    private val sentIds = HashSet<String>()
    private val retryCounts = HashMap<String, Int>()
    private val idSeq = AtomicInteger(0)

    fun enqueue(type: String, tripId: String, revision: Int, deviceId: String, payloadJson: String, ttlMs: Long = 10 * 60 * 1000): CompanionMessage {
        val msg = CompanionMessage(
            messageId = "msg_${System.currentTimeMillis().toString(16)}_${idSeq.incrementAndGet()}",
            type = type,
            tripId = tripId,
            revision = revision,
            deviceId = deviceId,
            createdAtMs = nowMs(),
            expiresAtMs = nowMs() + ttlMs,
            payloadJson = payloadJson
        )
        if (sentIds.contains(msg.messageId)) return msg // 去重
        sentIds.add(msg.messageId)
        queue.addLast(msg)
        if (queue.size > 30) queue.removeFirst() // 队列上限
        return msg
    }

    fun next(now: Long = nowMs()): CompanionMessage? {
        // 过期丢弃
        while (queue.isNotEmpty() && queue.first().isExpired(now)) queue.removeFirst()
        return queue.firstOrNull()
    }

    fun onSendResult(messageId: String, ok: Boolean): Boolean {
        if (ok) {
            queue.removeIf { it.messageId == messageId }
            retryCounts.remove(messageId)
            return true
        }
        val count = (retryCounts[messageId] ?: 0) + 1
        retryCounts[messageId] = count
        if (count >= maxRetry) {
            queue.removeIf { it.messageId == messageId } // 有限重试后放弃
            return false
        }
        return false
    }

    /** 解绑清除设备队列 */
    fun clearOnUnbind(): Boolean {
        queue.clear()
        retryCounts.clear()
        return queue.isEmpty()
    }

    fun size(): Int = queue.size
}
