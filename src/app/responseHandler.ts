import type { Context, Next } from 'koa';

import { mapError } from '@/app/mapError';
import { envelope } from '@/types/api';
import type { Logger } from '@/logging/Logger';
import { recordRequestError } from '@/logging/requestError';

/**
 * 包裹下游中间件与路由，将抛出的异常映射成统一失败信封。
 * 下游正常结束后，仅在 body 为假值且 status 为 404 时补充未找到响应。
 * 当前注册顺序中位于本中间件之前的 bodyParser、静态服务自身抛出的错误不在捕获范围内。
 *
 * @param logger 应用注入的日志实例，供此中间件处理的所有请求复用。
 * @returns Koa 中间件；等待下游完成再兜底响应，捕获值仅在这里记录一次诊断。
 * @remarks 不显式设置 status，业务错误语义记录在 body.code。mapError 只负责映射。
 */
const responseHandler = (logger: Logger) => {
  return async (ctx: Context, next: Next) => {
    try {
      await next();

      if (!ctx.body && ctx.status === 404) {
        ctx.body = envelope.fail(404, 'Not Found');
      }
    } catch (err: unknown) {
      ctx.body = mapError(err);
      recordRequestError(logger, err, ctx);
    }
  };
};

export default responseHandler;
