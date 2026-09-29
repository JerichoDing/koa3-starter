import 'reflect-metadata';
import 'tsconfig-paths/register';

// 应用会读取启动配置；固定测试配置，避免本地 .env 改变验收结果或依赖真实密钥。
process.env.JWT_SECRET = 'e2e-only-not-a-production-secret';
process.env.JWT_EXPIRES_IN = '2h';
process.env.PORT = '3000';
process.env.ENV = 'test';
process.env.API_DOCS_ENABLED = 'true';
// 普通 API 测试不连接数据库；只有 createTestDatabase 提供的独占实例可以持久化数据。
// 使用无服务的地址防止默认应用意外访问本机开发/正式数据库。
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '1';
process.env.DB_USER = 'e2e-unconfigured';
process.env.DB_PASS = 'e2e-only-not-a-production-password';
process.env.DB_NAME = 'e2e_unconfigured';
