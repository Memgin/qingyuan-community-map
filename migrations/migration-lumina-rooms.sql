-- =====================================================================
-- Lumina 同行 v3.6 —— 迁移：一人一句 · 同行房间
-- 文件：migrations/migration-lumina-rooms.sql
-- 约束：
--   * 不修改任何历史迁移；本迁移独立、幂等（IF NOT EXISTS）。
--   * 仅负责结构：rooms / room_members / room_inputs / room_events / room_mutations。
--   * 到期时间、唯一键与索引齐备；事件 seq 由业务层分配（room.event_seq）。
--   * 未在真实 D1 上执行（本轮无凭据、不部署）——执行前须在临时库验证，见 MIGRATION.md。
-- =====================================================================

-- 房间主表：房间状态、版本、事件游标、邀请信息与到期时间
CREATE TABLE IF NOT EXISTS lumina_rooms (
  room_id        TEXT PRIMARY KEY,
  status         TEXT NOT NULL DEFAULT 'open',           -- open | closed
  host_user_key  TEXT NOT NULL,                          -- 服务端会话确定的用户标识，绝不取自 body
  revision       INTEGER NOT NULL DEFAULT 0,             -- 条件更新基准
  event_seq      INTEGER NOT NULL DEFAULT 0,             -- 事件游标（单调递增）
  invite_code    TEXT NOT NULL,                          -- 随机、限时、可撤销；不能代替成员身份
  expires_at     TEXT NOT NULL,                          -- UTC ISO 截止时间
  json           TEXT NOT NULL,                          -- 行内完整 JSON（与列字段冗余由业务层保证一致）
  updated_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lumina_rooms_invite
  ON lumina_rooms (invite_code) WHERE status != 'closed';
CREATE INDEX IF NOT EXISTS idx_lumina_rooms_expiry ON lumina_rooms (expires_at);

-- 成员表：一人一行；(userId, roomId) 唯一；left_at 非空表示已离开（禁止再加入）
CREATE TABLE IF NOT EXISTS lumina_room_members (
  room_id    TEXT NOT NULL,
  user_key   TEXT NOT NULL,
  member_id  TEXT NOT NULL,                              -- A/B/C/D（房间内代号）
  role       TEXT NOT NULL DEFAULT 'member',             -- host | member（服务端从会话推导）
  joined_at  TEXT NOT NULL,
  left_at    TEXT,
  json       TEXT NOT NULL,
  PRIMARY KEY (room_id, user_key)
);
CREATE INDEX IF NOT EXISTS idx_lumina_members_room ON lumina_room_members (room_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lumina_members_slot
  ON lumina_room_members (room_id, member_id) WHERE left_at IS NULL;

-- 输入表：本人已确认字段。私密输入（visibility=private）仅本人在快照中可见，
-- 服务端绝不在事件或他人快照中下发原文。
CREATE TABLE IF NOT EXISTS lumina_room_inputs (
  room_id     TEXT NOT NULL,
  member_id   TEXT NOT NULL,
  visibility  TEXT NOT NULL DEFAULT 'private',           -- public | private
  json        TEXT NOT NULL,
  PRIMARY KEY (room_id, member_id)
);

-- 事件表：仅存写入时已脱敏的公共/定向事件；seq 为房间内单调游标
CREATE TABLE IF NOT EXISTS lumina_room_events (
  room_id    TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  event_id   TEXT NOT NULL,
  type       TEXT NOT NULL,
  revision   INTEGER NOT NULL,
  visibility TEXT NOT NULL,                              -- all | host | member:<id>
  json       TEXT NOT NULL,
  PRIMARY KEY (room_id, seq)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lumina_events_eid ON lumina_room_events (event_id);
CREATE INDEX IF NOT EXISTS idx_lumina_events_room_seq ON lumina_room_events (room_id, seq);

-- 幂等表：mutationId 以房间、用户和动作隔离；同 ID 不同载荷由业务层返回 409
CREATE TABLE IF NOT EXISTS lumina_room_mutations (
  mutation_key   TEXT PRIMARY KEY,                       -- roomId|userId|action|mutationId
  payload_digest TEXT NOT NULL,
  json           TEXT NOT NULL,
  created_at     TEXT NOT NULL
);

-- =====================================================================
-- 回退说明（不自动执行）：
--   DROP TABLE IF EXISTS lumina_room_mutations;
--   DROP TABLE IF EXISTS lumina_room_events;
--   DROP TABLE IF EXISTS lumina_room_inputs;
--   DROP TABLE IF EXISTS lumina_room_members;
--   DROP TABLE IF EXISTS lumina_rooms;
-- 回退只删除 v3.6 房间数据，不影响任何既有表。
-- =====================================================================
