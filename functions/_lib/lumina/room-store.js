/* =====================================================================
 * Lumina 同行 v3.6 —— functions/_lib/lumina/room-store.js
 * 房间存储适配器：
 *  - MemoryRoomStore：测试 / 临时库（共享同一业务逻辑，不碰生产 DB）
 *  - createD1RoomStore(env)：Pages Functions + D1 绑定（真实部署用）
 * 两套适配器实现同一异步接口，业务层 rooms.js 不感知差异。
 * ===================================================================== */

/* ---------------- 内存存储（测试与演示） ---------------- */

/** 存储层冲突标记（并发条件更新失败 / 唯一键冲突），业务层映射为 409 */
export class StorageConflict extends Error {
  constructor(reason) {
    super("storage_conflict: " + (reason || "conditional update failed"));
    this.name = "StorageConflict";
    this.reason = reason || "conflict";
  }
}

export function createMemoryRoomStore() {
  let rooms = new Map();
  let members = new Map(); // key roomId|userId
  let membersByRoom = new Map();
  let inputs = new Map(); // key roomId|memberId
  let eventsByRoom = new Map();
  let mutations = new Map();
  let seqByRoom = new Map();
  let pendingFault = null; // 测试注入：模拟写到一半存储异常（仅用于原子回滚验证）
  let txChain = Promise.resolve(); // 串行事务队列（等价 SQLite BEGIN IMMEDIATE，并发冲突只回滚本事务，绝不抹除已提交事务）

  function cloneMap(src) {
    const out = new Map();
    for (const [k, v] of src.entries()) out.set(k, JSON.parse(JSON.stringify(v)));
    return out;
  }

  function maybeInjectFault(opName) {
    if (pendingFault && pendingFault === opName) {
      pendingFault = null;
      throw new Error("simulated_storage_fault:" + opName);
    }
  }

  return {
    /**
     * v3.6.1-rc2 串行原子事务边界：
     * 1) 并发事务按序进入，确保每个事务拍到最新已提交快照；
     * 2) 任一步骤失败仅回滚当前事务，绝不影响先提交事务。
     */
    runAtomic(fn) {
      const run = txChain.then(async () => {
        const snap = {
          rooms: cloneMap(rooms),
          members: cloneMap(members),
          membersByRoom: cloneMap(membersByRoom),
          inputs: cloneMap(inputs),
          eventsByRoom: cloneMap(eventsByRoom),
          mutations: cloneMap(mutations),
          seqByRoom: cloneMap(seqByRoom)
        };
        try {
          return await fn();
        } catch (err) {
          rooms = snap.rooms;
          members = snap.members;
          membersByRoom = snap.membersByRoom;
          inputs = snap.inputs;
          eventsByRoom = snap.eventsByRoom;
          mutations = snap.mutations;
          seqByRoom = snap.seqByRoom;
          throw err;
        }
      });
      txChain = run.catch(() => {});
      return run;
    },
    rooms: {
      // v3.6.1：get 返回浅拷贝——业务层可能直接改写读出的行（如 revision += 1），
      // 条件更新必须比较存储行快照，绝不能被业务层对活引用的原地修改污染。
      async get(roomId) { const r = rooms.get(roomId); return r ? { ...r } : null; },
      async put(room) { rooms.set(room.roomId, { ...room }); },
      /**
       * v3.6.1：存储层条件更新（替代无条件 UPSERT）。
       * expectedRevision 为 null 表示建房 INSERT-if-absent；
       * 否则仅当当前行 revision === expectedRevision 时应用（原子比较，无先读后比窗口）。
       * 冲突抛 StorageConflict，由业务层映射 409。
       */
      async putConditional(room, expectedRevision) {
        const current = rooms.get(room.roomId) || null;
        if (expectedRevision == null) {
          if (current) throw new StorageConflict("room_exists");
          rooms.set(room.roomId, { ...room });
          return { ok: true };
        }
        if (!current) throw new StorageConflict("room_missing");
        if (current.revision !== expectedRevision) throw new StorageConflict("revision_mismatch");
        if (typeof room.revision !== "number" || room.revision < expectedRevision) {
          throw new StorageConflict("revision_regression");
        }
        rooms.set(room.roomId, { ...room });
        return { ok: true };
      },
      async findByInviteCode(code) {
        for (const r of rooms.values()) {
          if (r.inviteCode === code && r.status !== "closed") return { ...r };
        }
        return null;
      }
    },
    members: {
      async get(roomId, userId) { const m = members.get(roomId + "|" + userId); return m ? { ...m } : null; },
      async put(m) {
        // v3.6.1：成员槽位唯一（room_id + member_id，left_at IS NULL），由存储层保障并发加入
        const existingActive = (membersByRoom.get(m.roomId) || []).find(
          (x) => x.memberId === m.memberId && !x.leftAt && x.userId !== m.userId
        );
        if (existingActive) throw new StorageConflict("member_slot_taken");
        members.set(m.roomId + "|" + m.userId, { ...m });
        const list = membersByRoom.get(m.roomId) || [];
        const idx = list.findIndex((x) => x.userId === m.userId);
        if (idx >= 0) list[idx] = { ...m }; else list.push({ ...m });
        membersByRoom.set(m.roomId, list);
      },
      async listByRoom(roomId) {
        return [...(membersByRoom.get(roomId) || [])].map((m) => ({ ...m }));
      }
    },
    inputs: {
      async get(roomId, memberId) { const r = inputs.get(roomId + "|" + memberId); return r ? { ...r } : null; },
      async put(row) { inputs.set(row.roomId + "|" + row.memberId, { ...row }); },
      async listByRoom(roomId) {
        const out = [];
        for (const [k, v] of inputs.entries()) {
          if (k.startsWith(roomId + "|")) out.push({ ...v });
        }
        return out;
      }
    },
    events: {
      async append(room, ev) {
        maybeInjectFault("events.append");
        const list = eventsByRoom.get(room.roomId) || [];
        // v3.6.1：事件 seq 由存储层保障唯一（并发追加同 seq 抛冲突）
        if (list.some((e) => e.seq === ev.seq)) throw new StorageConflict("event_seq_taken");
        list.push({ ...ev });
        eventsByRoom.set(room.roomId, list);
        seqByRoom.set(room.roomId, list.length);
      },
      async listAfter(roomId, afterSeq, limit) {
        const list = eventsByRoom.get(roomId) || [];
        return list.filter((e) => e.seq > afterSeq).slice(0, limit).map((e) => ({ ...e }));
      }
    },
    mutations: {
      async get(key) { return mutations.get(key) || null; },
      async put(row) {
        // v3.6.1：幂等行只写一次；同键重复写入且载荷一致视为幂等命中，不一致抛冲突
        const existing = mutations.get(row.key);
        if (existing) {
          if (existing.payloadDigest !== row.payloadDigest) throw new StorageConflict("mutation_payload_conflict");
          return { ok: true, idempotent: true };
        }
        mutations.set(row.key, { ...row });
        return { ok: true };
      }
    },
    /* 测试辅助：直接读事件全量（含不可见事件，供审计断言） */
    _debug: {
      allEvents(roomId) { return [...(eventsByRoom.get(roomId) || [])]; },
      allInputs(roomId) {
        const out = [];
        for (const [k, v] of inputs.entries()) if (k.startsWith(roomId + "|")) out.push({ ...v });
        return out;
      },
      allMembers(roomId) { return [...(membersByRoom.get(roomId) || [])].map((m) => ({ ...m })); },
      rawRoom(roomId) { const r = rooms.get(roomId); return r ? { ...r } : null; },
      injectFaultOnce(opName) { pendingFault = opName; }
    }
  };
}

/* ---------------- D1 存储（真实部署适配） ----------------
 * 表结构见 migrations/migration-lumina-rooms.sql。
 * 注意：本适配器在本轮未连接线上数据库（无凭据、不部署），
 * 仅提供与 MemoryRoomStore 相同接口的实现，供负责人上线时接入。
 */
export function createD1RoomStore(env) {
  const db = env.DB;
  if (!db) throw new Error("D1RoomStore: env.DB 未绑定");

  async function one(sql, ...bindings) {
    return (await db.prepare(sql).bind(...bindings).first()) || null;
  }
  async function all(sql, ...bindings) {
    return (await db.prepare(sql).bind(...bindings).all()).results || [];
  }

  const parse = (row) => row && typeof row.json === "string" ? JSON.parse(row.json) : row;

  return {
    rooms: {
      async get(roomId) {
        return parse(await one("SELECT json FROM lumina_rooms WHERE room_id = ?", roomId));
      },
      async put(room) {
        await db.prepare(
          "INSERT INTO lumina_rooms (room_id, status, host_user_key, revision, event_seq, invite_code, expires_at, json, updated_at) VALUES (?,?,?,?,?,?,?,?,?) " +
          "ON CONFLICT(room_id) DO UPDATE SET status=excluded.status, revision=excluded.revision, event_seq=excluded.event_seq, invite_code=excluded.invite_code, expires_at=excluded.expires_at, json=excluded.json, updated_at=excluded.updated_at"
        ).bind(room.roomId, room.status, room.hostUserId, room.revision, room.eventSeq, room.inviteCode, room.expiresAt, JSON.stringify(room), new Date().toISOString()).run();
      },
      /**
       * v3.6.1：存储层条件更新（原子机制，非 JS 先读后比）。
       * UPDATE ... WHERE room_id=? AND revision=? 由 SQLite 在行级原子判定；
       * changes=0 即并发冲突（另一写请求已推进），由业务层映射 409。
       */
      async putConditional(room, expectedRevision) {
        const json = JSON.stringify(room);
        const updatedAt = new Date().toISOString();
        if (expectedRevision == null) {
          // 建房：INSERT-if-absent（room_id 主键原子防重）
          const res = await db.prepare(
            "INSERT INTO lumina_rooms (room_id, status, host_user_key, revision, event_seq, invite_code, expires_at, json, updated_at) VALUES (?,?,?,?,?,?,?,?,?) " +
            "ON CONFLICT(room_id) DO NOTHING"
          ).bind(room.roomId, room.status, room.hostUserId, room.revision, room.eventSeq, room.inviteCode, room.expiresAt, json, updatedAt).run();
          return { ok: Boolean(res.meta && res.meta.changes === 1) };
        }
        const res = await db.prepare(
          "UPDATE lumina_rooms SET status=?, revision=?, event_seq=?, invite_code=?, expires_at=?, json=?, updated_at=? " +
          "WHERE room_id=? AND revision=?"
        ).bind(room.status, room.revision, room.eventSeq, room.inviteCode, room.expiresAt, json, updatedAt, room.roomId, expectedRevision).run();
        return { ok: Boolean(res.meta && res.meta.changes === 1) };
      },
      async findByInviteCode(code) {
        const row = await one("SELECT json FROM lumina_rooms WHERE invite_code = ? AND status != 'closed'", code);
        return parse(row);
      }
    },
    members: {
      async get(roomId, userId) {
        return parse(await one("SELECT json FROM lumina_room_members WHERE room_id = ? AND user_key = ?", roomId, userId));
      },
      async put(m) {
        try {
          await db.prepare(
            "INSERT INTO lumina_room_members (room_id, user_key, member_id, role, joined_at, left_at, json) VALUES (?,?,?,?,?,?,?) " +
            "ON CONFLICT(room_id, user_key) DO UPDATE SET member_id=excluded.member_id, role=excluded.role, left_at=excluded.left_at, json=excluded.json"
          ).bind(
            m.roomId,
            m.userId,
            m.memberId,
            m.role,
            m.joinedAt || new Date().toISOString(),
            m.leftAt || null,
            JSON.stringify(m)
          ).run();
        } catch (err) {
          if (err && /UNIQUE constraint failed/i.test(String(err.message || err))) {
            throw new StorageConflict("member_slot_taken");
          }
          throw err;
        }
      },
      async listByRoom(roomId) {
        return (await all("SELECT json FROM lumina_room_members WHERE room_id = ?", roomId)).map(parse);
      }
    },
    inputs: {
      async get(roomId, memberId) {
        return parse(await one("SELECT json FROM lumina_room_inputs WHERE room_id = ? AND member_id = ?", roomId, memberId));
      },
      async put(row) {
        await db.prepare(
          "INSERT INTO lumina_room_inputs (room_id, member_id, visibility, json) VALUES (?,?,?,?) " +
          "ON CONFLICT(room_id, member_id) DO UPDATE SET visibility=excluded.visibility, json=excluded.json"
        ).bind(row.roomId, row.memberId, row.visibility, JSON.stringify(row)).run();
      },
      async listByRoom(roomId) {
        return (await all("SELECT json FROM lumina_room_inputs WHERE room_id = ?", roomId)).map(parse);
      }
    },
    events: {
      async append(room, ev) {
        try {
          await db.prepare(
            "INSERT INTO lumina_room_events (room_id, seq, event_id, type, revision, visibility, json) VALUES (?,?,?,?,?,?,?)"
          ).bind(ev.roomId, ev.seq, ev.eventId, ev.type, ev.revision, ev.visibility, JSON.stringify(ev)).run();
        } catch (err) {
          if (err && /UNIQUE constraint failed/i.test(String(err.message || err))) {
            throw new StorageConflict("event_seq_taken");
          }
          throw err;
        }
      },
      async listAfter(roomId, afterSeq, limit) {
        return (await all(
          "SELECT json FROM lumina_room_events WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
          roomId, afterSeq, limit
        )).map(parse);
      }
    },
    mutations: {
      async get(key) {
        return parse(await one("SELECT json FROM lumina_room_mutations WHERE mutation_key = ?", key));
      },
      async put(row) {
        // v3.6.1：同键重复写入时核对载荷摘要——一致幂等命中，不一致抛冲突（存储层保障）
        const res = await db.prepare(
          "INSERT INTO lumina_room_mutations (mutation_key, payload_digest, json, created_at) VALUES (?,?,?,?) " +
          "ON CONFLICT(mutation_key) DO NOTHING"
        ).bind(row.key, row.payloadDigest, JSON.stringify(row), row.createdAt || new Date().toISOString()).run();
        if (res.meta && res.meta.changes === 1) return { ok: true };
        const existing = await one("SELECT payload_digest FROM lumina_room_mutations WHERE mutation_key = ?", row.key);
        if (existing && existing.payload_digest === row.payloadDigest) return { ok: true, idempotent: true };
        throw new StorageConflict("mutation_payload_conflict");
      }
    }
  };
}
