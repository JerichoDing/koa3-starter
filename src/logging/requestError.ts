import type { Context } from 'koa';
import { ZodError } from 'zod';

import { AppError } from '@/errors/AppError';
import type { Logger } from './Logger';

/**
 * 记录一条请求异常诊断；响应中间件和 Koa 错误事件共用相同分级规则。
 * 参数校验、HTTP 4xx 和预期业务失败为警告；显式业务 5xx 及未知异常为错误。
 * AppError 的业务码不一定是 HTTP 状态，因此其他自定义业务码仍按预期失败处理。
 *
 * @param logger 当前应用注入的日志实例。
 * @param error 捕获值，可以是 Error、普通对象或原始值；完整交给 Logger 保留堆栈。
 * @param ctx 可选请求上下文，仅记录方法和路径，不输出整个上下文。
 * @remarks Koa 发出 error 事件时尚未设置最终 ctx.status，必须从异常读取状态。
 * 本函数不修改响应，也不跨请求缓存错误，复用同一 Error 的两次请求仍分别记录。
 */
export function recordRequestError(logger: Logger, error: unknown, ctx?: Context): void {
  let code = 500;
  let expected = false;

  if (error instanceof AppError) {
    code = error.code;
    expected = !(code >= 500 && code < 600);
  } else if (error instanceof ZodError) {
    code = 400;
    expected = true;
  } else if (typeof error === 'object' && error !== null) {
    const candidate = error as { status?: unknown; statusCode?: unknown };
    const status = typeof candidate.status === 'number' ? candidate.status : candidate.statusCode;
    if (typeof status === 'number') {
      code = status;
      expected = status >= 400 && status < 500;
    }
  }

  const level = expected ? 'warn' : 'error';
  logger[level]('请求处理失败', { method: ctx?.method, path: ctx?.path, code }, error);
}
