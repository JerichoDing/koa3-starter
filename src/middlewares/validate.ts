import type { Context, Next } from 'koa';
import { ZodType, ZodError } from 'zod';

import { AppError } from '@/errors/AppError';

/**
 * 根据请求 schema 创建校验中间件，统一校验 body、query 和路径 params。
 * 使用 parseAsync 支持异步校验与转换；成功结果写入 ctx.state.validated，供下游读取。
 * 原始 ctx.request.body、ctx.query、ctx.params 不会被解析结果替换。
 *
 * @param schema 接收 { body, query, params } 结构的 Zod schema，输出类型由 T 表示。
 * @returns 先校验、再等待下游执行的 Koa 中间件。
 * @throws 校验或下游抛出的 ZodError 会转换为 AppError(400)，仅保留第一条校验消息；
 * 其他异常原样抛出，由外层响应中间件处理。
 * @remarks 校验失败时不会调用 next；字段默认值、转换和未知字段处理均由 schema 决定。
 */
export const validate = <T extends Record<string, unknown>>(schema: ZodType<T>) => {
  return async (ctx: Context, next: Next) => {
    try {
      const validatedData = await schema.parseAsync({
        body: ctx.request.body,
        query: ctx.query,
        params: ctx.params,
      });

      ctx.state.validated = validatedData;

      await next();
    } catch (error) {
      if (error instanceof ZodError) {
        throw new AppError(400, error.issues[0]?.message ?? '参数校验失败');
      }
      throw error;
    }
  };
};
