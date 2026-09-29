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

// 保留独立实例，文档可仅覆盖这个 coercion 节点的输入定义，不改变运行时校验。
const ageSchema = z.coerce.number().min(1).default(1);

const userSchema = z.object({
  body: z.object({
    username: z.string().min(3).describe('用户名，至少 3 个字符'),
    age: ageSchema,
    ids: z
      .string()
      .transform((val) => val.split(',').map(Number))
      // 转化后可以继续接校验
      .pipe(z.array(z.number()).min(1, '至少需要一个ID')),
  }),
});
type UserReqData = z.infer<typeof userSchema>;

const validationResponse = z.union([
  z.object({
    code: z.literal(0),
    msg: z.string(),
    data: z.object({
      // bodyparser 解析后的对象，保留额外字段和输入类型；并非原始 HTTP 字节。
      rawBody: z.looseObject({
        username: z.string().min(3),
        age: z.unknown().optional(),
        ids: z.string(),
      }),
      body: userSchema.shape.body,
    }),
  }),
  z.object({ code: z.literal(400), msg: z.string(), data: z.null() }),
]);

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

  /**
   * 展示原始请求和 Zod 转换结果的差异；由 Route 先挂载 validate，再调用此方法。
   * ctx.state.validated 已含默认年龄和数字 ID 数组，额外字段只保留在 rawBody。
   * ids 沿用 Number 转换规则：空片段变成 0，负数和小数仍合法；非数值由校验拦截。
   * @param ctx 当前请求上下文；校验失败不会执行此方法，而由全局中间件返回 code=400。
   */
  @Route('post', '/validate', {
    summary: '参数校验与转换示例',
    description:
      'username 至少 3 个字符。age 缺省为 1；ids 按逗号分隔并逐项执行 Number，空片段转为 0，允许负数和小数。校验失败仍返回 HTTP 200，以 code=400 表示失败。',
    tags: ['示例'],
    request: userSchema,
    requestExample: { username: 'alice', age: '2', ids: '1,,3', extra: 'kept' },
    inputOverrides: new Map([
      [
        ageSchema,
        {
          default: 1,
          description:
            '输入经 Number(value) 转换后必须为大于等于 1 的有限数字；允许数字、数字字符串，以及当前转换规则可接受的 true、单元素数组等。省略时使用 1。',
          examples: [2, '2', true, [2]],
        },
      ],
    ]),
    responses: {
      200: {
        description: '成功时 code=0，返回原始值与转换结果；校验失败时 code=400、data=null。',
        schema: validationResponse,
      },
    },
  })
  async validate(ctx: Context) {
    const { body } = ctx.state.validated as UserReqData;
    const rawBody = ctx.request.body;
    this.logger.info('parseBody', body);
    this.logger.info('rawBody', rawBody);

    return ctx.ok({ rawBody, body });
  }
}
