import { inject } from 'tsyringe';
import z from 'zod';
import type { Context } from 'koa';
import { Controller, Route } from '@/http/decorators';
import { Logger } from '@/logging/Logger';

// 保留示例接口的宽松 Number 转换和 rawBody 语义，避免脚手架文档与运行时分叉。
const ageSchema = z.coerce.number().min(1).default(1);
const userSchema = z.object({
  body: z.object({
    username: z.string().min(3).describe('用户名，至少 3 个字符'),
    age: ageSchema,
    ids: z
      .string()
      .transform((val) => val.split(',').map(Number))
      .pipe(z.array(z.number()).min(1, '至少需要一个ID')),
  }),
});
type UserReqData = z.infer<typeof userSchema>;
const validationResponse = z.union([
  z.object({
    code: z.literal(0),
    msg: z.string(),
    data: z.object({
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
export class ValidationController {
  constructor(@inject(Logger) private readonly logger: Logger) {}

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
