import { server } from '@/app/index';
import { config } from '@/config/index';
import { bootstrapLogger } from '@/logging/bootstrap';

/** 监听失败由启动容器记录一次，并保留失败退出码；不安装进程级异常监听。 */
const onStartupError = (error: Error) => {
  bootstrapLogger.error('服务启动失败:', error);
  process.exitCode = 1;
};

server.once('error', onStartupError);
server.listen(config.port, () => {
  server.removeListener('error', onStartupError);
  bootstrapLogger.info(`Server is running at http://127.0.0.1:${config.port} [${config.env}]`);
});
