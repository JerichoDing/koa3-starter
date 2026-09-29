import type { Context } from 'koa';
import { inject } from 'tsyringe';
import z from 'zod';
import { Controller, Route } from '@/http/decorators';
import { TodoService } from '@/services/TodoService';

const title = z.string().trim().min(1, '请输入待办标题').max(200, '标题最多 200 个字符');
const params = z.object({
  id: z
    .string()
    .regex(/^[1-9]\d*$/, 'ID 必须是正整数')
    .pipe(z.coerce.number<string>().int().positive().max(4_294_967_295)),
});
const createRequest = z.object({ body: z.object({ title }) });
const updateRequest = z.object({
  params,
  body: z
    .object({ title: title.optional(), completed: z.boolean().optional() })
    .refine(
      (value) => value.title !== undefined || value.completed !== undefined,
      '至少提供标题或完成状态'
    ),
});
const deleteRequest = z.object({ params });
const todoResponse = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  completed: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

/** 所有待办 API 沿用 HTTP 200 业务信封；响应 Schema 只描述输出，不执行额外校验。 */
function response(data: z.ZodType) {
  return {
    200: {
      description: 'code=0 成功，400 参数无效，404 待办不存在，500 服务异常；失败时 data=null。',
      schema: z.union([
        z.object({ code: z.literal(0), msg: z.string(), data }),
        z.object({
          code: z.union([z.literal(400), z.literal(404), z.literal(500)]),
          msg: z.string(),
          data: z.null(),
        }),
      ]),
    },
  };
}

@Controller('/api/todos')
export class TodoController {
  constructor(@inject(TodoService) private readonly todos: TodoService) {}

  @Route('get', '', {
    summary: '获取共享待办列表',
    tags: ['待办'],
    description: '所有访问者共用同一列表，按创建时间和 ID 倒序返回。',
    responses: response(z.array(todoResponse)),
  })
  async list(ctx: Context) {
    ctx.ok(await this.todos.list());
  }

  @Route('post', '', {
    summary: '新增待办',
    tags: ['待办'],
    request: createRequest,
    description: '标题去掉首尾空白后须为 1–200 个字符，初始完成状态为 false。',
    requestExample: { title: '整理全栈项目' },
    responses: response(todoResponse),
  })
  async create(ctx: Context) {
    const { body } = ctx.state.validated as z.infer<typeof createRequest>;
    ctx.ok(await this.todos.create(body));
  }

  @Route('patch', '/:id', {
    summary: '修改待办标题或完成状态',
    tags: ['待办'],
    request: updateRequest,
    description: 'title 和 completed 至少提供一项。不存在的 ID 返回业务码 404。',
    requestExample: { title: '完成项目验收', completed: true },
    responses: response(todoResponse),
  })
  async update(ctx: Context) {
    const { params, body } = ctx.state.validated as z.infer<typeof updateRequest>;
    ctx.ok(await this.todos.update(params.id, body));
  }

  @Route('delete', '/:id', {
    summary: '删除待办',
    tags: ['待办'],
    request: deleteRequest,
    responses: response(z.null()),
  })
  async remove(ctx: Context) {
    const { params } = ctx.state.validated as z.infer<typeof deleteRequest>;
    await this.todos.remove(params.id);
    ctx.ok();
  }
}
