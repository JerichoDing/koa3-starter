import { sql } from 'drizzle-orm';
import { boolean, datetime, int, mysqlTable, varchar } from 'drizzle-orm/mysql-core';

/** 时间存为 UTC 的毫秒精度 DATETIME，避免数据库会话时区影响 HTTP 时间输出。 */
export const todos = mysqlTable('todos', {
  id: int('id', { unsigned: true }).autoincrement().primaryKey(),
  title: varchar('title', { length: 200 }).notNull(),
  completed: boolean('completed').notNull().default(false),
  createdAt: datetime('created_at', { mode: 'date', fsp: 3 })
    .notNull()
    .default(sql`(UTC_TIMESTAMP(3))`),
  updatedAt: datetime('updated_at', { mode: 'date', fsp: 3 })
    .notNull()
    .default(sql`(UTC_TIMESTAMP(3))`),
});
