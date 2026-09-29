import type Koa from 'koa';

import { envelope, type ApiBody } from '@/types/api';

/**
 * 为指定应用的 Context 原型安装统一响应方法，供该应用的所有请求复用。
 * ok 写入成功信封，fail 写入失败信封，error 保留为 fail 的兼容别名。
 * 方法会覆盖当前请求的 body，但不显式设置 status；最终 HTTP 状态仍由 Koa 决定。
 *
 * @param app 需要扩展响应能力的 Koa 应用，应在处理请求前调用。
 * @returns 无返回值；直接修改 app.context 上的同名方法。
 */
export function extendContext(app: Koa) {
  /** 将业务数据写入成功信封；未传数据时为 null，未传消息时为 success。 */
  app.context.ok = function <T>(this: Koa.Context, data: T | null = null, msg = 'success') {
    this.body = envelope.ok(data, msg) satisfies ApiBody<T>;
  };

  /** 将业务错误码与消息写入失败信封，data 固定为 null。 */
  const fail = function (this: Koa.Context, code: number, msg: string) {
    this.body = envelope.fail(code, msg);
  };

  app.context.fail = fail;
  app.context.error = fail;
}
