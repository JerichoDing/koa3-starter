import dotenv from 'dotenv';
import z from 'zod';
import { bootstrapLogger } from '@/logging/bootstrap';
import { databaseEnvSchema, readDatabaseConfig } from './database';

dotenv.config({ quiet: true });

const envSchema = z.object({
  ...databaseEnvSchema.shape,
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  ENV: z.string().default('development'),
  JWT_SECRET: z.string().min(1, 'JWT_SECRET is required'),
  JWT_EXPIRES_IN: z.string().min(1).default('2h'),
  API_DOCS_ENABLED: z.enum(['true', 'false']).optional(),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  bootstrapLogger.error('Invalid environment variables:', parsedEnv.error.flatten().fieldErrors);
  process.exit(1);
}

const env = parsedEnv.data;

export const config = {
  port: env.PORT,
  env: env.ENV,
  // 显式开关优先；未配置时仅 production 默认关闭，避免把字符串 "false" 当成真值。
  apiDocsEnabled:
    env.API_DOCS_ENABLED === undefined ? env.ENV !== 'production' : env.API_DOCS_ENABLED === 'true',
  database: readDatabaseConfig(process.env),

  // JWT
  jwtSecret: env.JWT_SECRET,
  jwtExpiresIn: env.JWT_EXPIRES_IN,
};
