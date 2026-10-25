import { randomBytes } from 'node:crypto';
import { MySqlContainer, type StartedMySqlContainer } from '@testcontainers/mysql';
import type { DatabaseConfig } from '../../src/config/database';
import { migrateDatabase } from '../../src/db/migrate';

export interface TestDatabase {
  config: DatabaseConfig;
  env: Record<string, string>;
  container: StartedMySqlContainer;
  close(): Promise<void>;
}

/** 仅传递本次隔离数据库地址和固定假密码，不读取或复制开发者的 .env。 */
export function databaseEnv(config: DatabaseConfig): Record<string, string> {
  return {
    DB_HOST: config.host,
    DB_PORT: String(config.port),
    DB_USER: config.user,
    DB_PASS: config.password,
    DB_NAME: config.database,
  };
}

/**
 * 为中高难度 HTTP/浏览器场景创建独占 MySQL 8.4，并执行仓库提交的真实迁移。
 * @param label 工件关联名，仅作为测试库名称前缀，不能指定外部数据库。
 * @param options 仅交付验收使用 migrate=false，由包内命令完成首次迁移；其他场景默认源码迁移。
 * @returns 当前容器配置及幂等清理函数；调用方先关闭应用池，再关闭容器。
 * @throws Docker 不可用、数据库未就绪或迁移失败时直接失败，不静默跳过验收。
 */
export async function createTestDatabase(
  label: string,
  options: { migrate?: boolean } = {}
): Promise<TestDatabase> {
  const database = `e2e_${label.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 30)}_${randomBytes(4).toString('hex')}`;
  const container = await new MySqlContainer('mysql:8.4')
    .withDatabase(database)
    .withUsername('e2e_user')
    .withUserPassword('e2e-only-not-a-production-password')
    .withRootPassword('e2e-only-not-a-production-root-password')
    .withStartupTimeout(120_000)
    .start();
  const config: DatabaseConfig = {
    host: container.getHost(),
    port: container.getPort(),
    user: container.getUsername(),
    password: container.getUserPassword(),
    database: container.getDatabase(),
  };
  try {
    if (options.migrate !== false) await migrateDatabase(config);
  } catch (error) {
    try {
      await container.stop();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], '测试迁移失败且 MySQL 容器清理失败');
    }
    throw error;
  }
  let closed = false;
  return {
    config,
    env: databaseEnv(config),
    container,
    async close() {
      if (closed) return;
      await container.stop();
      closed = true;
    },
  };
}
