import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import { createPool, type Pool } from 'mysql2/promise';
import type { DatabaseConfig } from '@/config/database';
import * as schema from './schema';

/** 每个应用拥有独立连接池；组装时不连接数据库，首次业务查询才创建连接。 */
export class Database {
  private pool?: Pool;
  private database?: MySql2Database<typeof schema>;
  private closed = false;

  constructor(private readonly config: DatabaseConfig) {}

  /** 延迟创建连接池；不执行迁移，连接或查询异常由请求捕获链路统一处理。 */
  get client(): MySql2Database<typeof schema> {
    if (this.closed) throw new Error('数据库连接已关闭');
    if (!this.database) {
      this.pool = createPool({
        ...this.config,
        charset: 'utf8mb4',
        timezone: 'Z',
        connectionLimit: 10,
        connectTimeout: 5_000,
      });
      this.database = drizzle(this.pool, { schema, mode: 'default' });
    }
    return this.database;
  }

  /** 应用退出时释放连接；允许重复清理，关闭后不再隐式创建新的连接池。 */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pool?.end();
  }
}
