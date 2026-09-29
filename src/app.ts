import { app, server, disposeApp } from '@/app/index';
import { config } from '@/config/index';
import { bootstrapLogger } from '@/logging/bootstrap';

/** 监听失败由启动容器记录一次，并保留失败退出码；不安装进程级异常监听。 */
const onStartupError = (error: Error) => {
  bootstrapLogger.error('服务启动失败:', error);
  process.exitCode = 1;
  void disposeApp(app).catch((error) => bootstrapLogger.error('资源释放失败:', error));
};

server.once('error', onStartupError);
server.listen(config.port, () => {
  server.removeListener('error', onStartupError);
  bootstrapLogger.info(`Server is running at http://127.0.0.1:${config.port} [${config.env}]`);
});

/** 先停止接收请求，再释放连接池；超时关闭残留 HTTP 连接，避免停机无限等待。 */
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const timeout = setTimeout(() => server.closeAllConnections(), 10_000);
  timeout.unref();
  try {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  } catch (error) {
    bootstrapLogger.error('服务关闭失败:', error);
    process.exitCode = 1;
  } finally {
    clearTimeout(timeout);
    // HTTP 关闭失败也必须尝试释放池，避免一次清理错误跳过其余资源。
    try {
      await disposeApp(app);
    } catch (error) {
      bootstrapLogger.error('资源释放失败:', error);
      process.exitCode = 1;
    }
  }
}

process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
