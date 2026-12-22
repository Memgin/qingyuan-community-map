# MIGRATION · v3.6 数据迁移说明

## 新增迁移

- 文件：`migrations/migration-lumina-rooms.sql`（独立、幂等，`CREATE TABLE IF NOT EXISTS`）
- 新表 5 张：
  - `lumina_rooms`（房间主表：revision 条件更新基准、event_seq 事件游标、邀请码、到期时间）
  - `lumina_room_members`（成员；`PRIMARY KEY(room_id,user_key)`；`left_at` 非空表示已离开；活跃成员 member_id 唯一索引）
  - `lumina_room_inputs`（本人已确认输入；`visibility=private` 的原文绝不出现在事件或他人快照）
  - `lumina_room_events`（事件；`PRIMARY KEY(room_id,seq)`，event_id 全局唯一索引；visibility 脱敏）
  - `lumina_room_mutations`（mutationId 幂等表；`PRIMARY KEY(mutation_key)`，payload_digest 防同 ID 异载荷）
- 不修改任何历史迁移；回退语句见迁移文件尾部注释（仅删除 v3.6 五表，不影响既有表）。

## 执行边界（重要）

- **本轮未在真实 D1 上执行**（无凭据、不部署）。上表结构经过本地逻辑验证（MemoryRoomStore 与 D1 适配器同接口），但 **SQL 层面未运行**——负责人执行前必须先在临时库验证。
- 临时库验证步骤（负责人执行）：
  1. `wrangler d1 execute <临时库> --local --file=migrations/migration-lumina-rooms.sql`
  2. 重复执行一次，确认幂等（IF NOT EXISTS 不报错）；
  3. 插入两成员（同房间、同 member_id 且 left_at IS NULL）应违反 `idx_lumina_members_slot` 唯一索引；
  4. 插入重复 event_id 应违反 `idx_lumina_events_eid`；
  5. 对同一 `mutation_key` 二次 INSERT（ON CONFLICT DO NOTHING）应只保留一行；
  6. 验证后删除临时库，不触碰线上 DB。
- 生产执行顺序：先在临时库通过全部 6 项 → 备份 → 生产执行迁移 → 部署 `functions/_lib/api.js`（已注册路由）→ 冒烟：POST /api/lumina/rooms 返回 401（未登录）即正常。

## 端侧数据

- 旧草稿键 `lumina-v3-draft-v2`（schemaVersion 3）完全保留；rc3 引擎 `migrateLegacyDraftV3` 未改动。
- v3.6 扩展新增键全部位于独立命名空间 `lumina-v36-flags-v1` 与 `lumina36:*`，与旧数据零交集；关闭全部开关即回到 rc3 行为（S01 已测）。
- 记忆存储键 `lumina36:mem:<user>:entry_*`；一键清空只删这些键。

## 回退

- 服务端：不部署 api.js 新路由即可（旧客户端不感知）；已部署则执行迁移文件尾部的 DROP 语句回退。
- 端侧：功能开关面板把六开关全关；或回滚 `extensions/` 目录与 index.html 中新增的 script/link 标签（旧引擎与旧 UI 未被结构性修改）。
