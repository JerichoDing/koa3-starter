import 'reflect-metadata';
import 'tsconfig-paths/register';

// 应用会读取启动配置；固定测试配置，避免本地 .env 改变验收结果或依赖真实密钥。
process.env.JWT_SECRET = 'e2e-only-not-a-production-secret';
process.env.JWT_EXPIRES_IN = '2h';
process.env.PORT = '3000';
process.env.ENV = 'test';
process.env.API_DOCS_ENABLED = 'true';
