import z from 'zod';

/** 独立数据库配置不依赖 JWT；迁移命令与应用启动共用同一份校验规则。 */
export const databaseEnvSchema = z.object({
  DB_HOST: z.string().trim().min(1).default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().min(1).max(65535).default(3306),
  DB_USER: z.string().trim().min(1).default('koa'),
  DB_PASS: z.string().min(1).default('local-development-only'),
  DB_NAME: z
    .string()
    .regex(/^[A-Za-z0-9_]+$/, 'DB_NAME 仅允许字母、数字和下划线')
    .max(64)
    .default('koa_fullstack'),
});

export interface DatabaseConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/** 仅返回连接所需字段；校验失败交给调用方报告，不打印密码或原始环境变量。 */
export function readDatabaseConfig(environment: NodeJS.ProcessEnv): DatabaseConfig {
  const values = databaseEnvSchema.parse(environment);
  return {
    host: values.DB_HOST,
    port: values.DB_PORT,
    user: values.DB_USER,
    password: values.DB_PASS,
    database: values.DB_NAME,
  };
}
