import { ZodError } from 'zod';

import { AppError } from '@/errors/AppError';
import { envelope, type ApiBody } from '@/types/api';

/**
 * 按 AppError、ZodError、带数值 status 的错误对象、未知错误的顺序生成失败信封。
 * AppError 仅在 expose 为 true 时公开原消息；ZodError 只采用第一条校验消息。
 * 带 status 的对象仅在 status >= 400 时使用该值；公开 message 还必须满足
 * Koa Error 的 expose 约定，5xx 默认隐藏内部细节。
 *
 * @param err 任意捕获值，允许不是 Error 实例。
 * @returns data 固定为 null 的失败信封；未识别错误统一返回 500 与通用消息。
 * @remarks 只负责错误映射，不记录日志、不接触 Context 或 HTTP 状态，避免重复诊断。
 */
export function mapError(err: unknown): ApiBody<null> {
  if (err instanceof AppError) {
    return envelope.fail(err.code, err.expose ? err.message : 'error');
  }

  if (err instanceof ZodError) {
    return envelope.fail(400, err.issues[0]?.message ?? '参数校验失败');
  }

  if (typeof err === 'object' && err !== null && 'status' in err) {
    const status = (err as { status?: number }).status;
    const expose = (err as { expose?: boolean }).expose;
    const message = err instanceof Error && typeof status === 'number' && expose !== false && (expose === true || status < 500)
      ? err.message
      : 'error';
    if (typeof status === 'number' && status >= 400) {
      return envelope.fail(status, message || 'error');
    }
  }

  return envelope.fail(500, 'Internal Server Error');
}
