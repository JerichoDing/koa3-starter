import { Controller, Route } from '@/http/decorators';
import type { Context } from 'koa';
import z from 'zod';

@Controller('')
export class HealthController {
  /** 返回进程存活状态、当前环境及请求时刻；不检查数据库或其他外部依赖的健康状况。 */
  @Route('get', '/health', {
    summary: '健康检查',
    tags: ['系统'],
    responses: {
      200: {
        description: '服务正常运行',
        schema: z.object({
          code: z.literal(0),
          msg: z.string(),
          data: z.object({ status: z.literal('ok'), env: z.string(), timestamp: z.iso.datetime() }),
        }),
      },
    },
  })
  async health(ctx: Context) {
    ctx.ok({
      status: 'ok',
      env: process.env.ENV || 'development',
      timestamp: new Date().toISOString(),
    });
  }
}
