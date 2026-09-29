import 'reflect-metadata';
import type { Server } from 'node:http';
import type { Context } from 'koa';
import { inject } from 'tsyringe';
import z from 'zod';

import { Controller, Route } from '../../src/http/decorators';
import { Logger } from '../../src/logging/Logger';
import { createApp } from '../../src/app/index';

const response = {
  200: { description: 'Logging E2E response', schema: z.unknown() },
};

/** 仅由 E2E 子进程注册，以真实 HTTP 调用验证 DI 和终端输出。 */
@Controller('/__logging')
class LoggingServerController {
  constructor(@inject(Logger) private readonly logger: Logger) { }

  @Route('get', '/normal', { summary: 'E2E normal log', responses: response })
  async normal(ctx: Context) {
    await Promise.resolve();
    this.logger.log('E2E_NORMAL', { id: 'sku-42' });
    const circular: { self?: unknown } = {};
    circular.self = circular;
    this.logger.info('E2E_CIRCULAR', circular);
    this.logger.warn('E2E_WARNING', { reason: 'retryable' });
    ctx.ok({ id: 'sku-42' });
  }

  @Route('get', '/error', { summary: 'E2E automatic error', responses: response })
  async error() {
    await Promise.resolve();
    throw new Error('E2E_UNKNOWN_ERROR');
  }
}

const app = createApp({ docsEnabled: false, additionalControllers: [LoggingServerController] });
app.listen(0, '127.0.0.1', function (this: Server) {
  const address = this.address();
  if (address && typeof address !== 'string') process.stdout.write(`E2E_PORT:${address.port}\n`);
});
