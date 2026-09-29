import path from 'node:path';
import dotenv from 'dotenv';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import { readDatabaseConfig, type DatabaseConfig } from '@/config/database';
import { Database } from './Database';

/** 执行仓库中的版本化迁移并始终关闭连接；重复运行只执行尚未记录的迁移。 */
export async function migrateDatabase(
  config: DatabaseConfig,
  migrationsFolder = path.resolve(__dirname, '../../drizzle')
): Promise<void> {
  const database = new Database(config);
  try {
    await migrate(database.client, { migrationsFolder });
  } finally {
    await database.close();
  }
}

// 源码命令与编译产物均可执行；数据库工具无需设置 JWT_SECRET。
if (require.main === module) {
  dotenv.config({ quiet: true });
  Promise.resolve()
    .then(() => migrateDatabase(readDatabaseConfig(process.env)))
    .then(() => console.log('数据库迁移完成'))
    .catch(() => {
      // 驱动异常可能带连接信息，命令只报告失败，不把密码写入终端。
      console.error('数据库迁移失败，请检查 DB_* 配置、数据库连接和迁移文件');
      process.exitCode = 1;
    });
}
