import type { Context, Next } from 'koa';
import type { Logger } from '@/logging/Logger';

/**
 * 记录下游请求处理耗时，并在下游成功或抛错后都输出一条访问日志。
 *
 * @param logger 当前应用注入的日志实例；访问日志统一为 info，与异常诊断分开。
 * @returns Koa 中间件；从请求中读取方法、路径、HTTP 状态和下游耗时，不修改响应。
 * @throws 下游抛出的异常会原样继续传播，本中间件不负责错误映射。
 * @remarks 日志中的状态是 ctx.status，不是统一响应信封中的业务 code。
 */
export function requestLogger(logger: Logger) {
  return async (ctx: Context, next: Next) => {
    const startAt = Date.now();

    try {
      await next();
    } finally {
      const durationMs = Date.now() - startAt;
      logger.info(`${ctx.method} ${ctx.path} ${ctx.status} - ${durationMs}ms`);
    }
  };
}
