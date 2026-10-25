import { Controller, Route } from '@/http/decorators';
import type { Context } from 'koa';
import z from 'zod';
import { inject } from 'tsyringe';
import { Logger } from '@/logging/Logger';
import { TodoService } from '@/services/TodoService';
import { WebRuntimeToken, type WebRuntime } from '@/ssr/runtime';
import { recordRequestError } from '@/logging/requestError';
import type { Todo } from '@/shared/todo';

/** 故障页不依赖数据库或前端产物，让服务恢复后可通过普通链接重试。 */
function unavailablePage(status: 500 | 503) {
  const message = status === 503 ? '数据库暂时不可用，请稍后重试。' : '页面暂时无法加载，请稍后重试。';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>暂时无法加载</title></head><body><main><h1>暂时无法加载</h1><p>${message}</p><a href="/">刷新重试</a></main></body></html>`;
}

@Controller('')
export class HomeController {
  /** 由应用容器提供 Logger，与请求中间件及异常处理共用实例。 */
  constructor(
    @inject(Logger) private readonly logger: Logger,
    @inject(TodoService) private readonly todos: TodoService,
    @inject(WebRuntimeToken) private readonly web: WebRuntime
  ) {}

  /** 首屏读取数据库并生成 React HTML；数据库与渲染故障各记录一次，保留页面错误状态。 */
  @Route('get', '/', {
    summary: '待办事项 SSR 首页',
    tags: ['示例'],
    responses: {
      200: {
        description: '包含数据库待办和客户端初始数据的 React HTML',
        contentType: 'text/html',
        schema: z.string(),
      },
      503: { description: '数据库暂时不可用，可刷新重试', contentType: 'text/html', schema: z.string() },
      500: { description: '页面渲染失败', contentType: 'text/html', schema: z.string() },
    },
  })
  async home(ctx: Context) {
    ctx.type = 'html';
    ctx.set('Cache-Control', 'no-store');
    let todos: Todo[];
    try {
      todos = await this.todos.list();
    } catch (error) {
      ctx.body = unavailablePage(503);
      ctx.status = 503;
      recordRequestError(this.logger, error, ctx);
      return;
    }
    try {
      ctx.body = await this.web.renderPage({ todos });
    } catch (error) {
      ctx.body = unavailablePage(500);
      ctx.status = 500;
      recordRequestError(this.logger, error, ctx);
    }
  }
}
