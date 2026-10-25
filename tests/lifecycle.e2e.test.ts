import 'reflect-metadata';
import { createServer, type Server } from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import request from 'supertest';
import type { Context } from 'koa';
import { container, inject, injectable, Lifecycle } from 'tsyringe';
import { expect, it } from 'vitest';
import z from 'zod';
import { createApp, disposeApp } from '../src/app/index';
import { Controller, Route } from '../src/http/decorators';

// 失败方式：路由另建 scope 导致泄漏；跨应用共享资源；重复销毁；
// 页面清理失败阻断 DI 清理；错误路由组装后资源遗留；错误销毁外部父容器。
it('LIFE-001 两应用真实 TCP 资源隔离、重复释放及失败清理仍释放其他资源', async () => {
  const instances: Resource[] = [];
  @injectable()
  class Resource {
    readonly server = createServer();
    count = 0;
    constructor() {
      instances.push(this);
    }
    async open() {
      await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    }
    async dispose() {
      this.count++;
      if (this.server.listening)
        await new Promise<void>((resolve, reject) =>
          this.server.close((error) => (error ? reject(error) : resolve()))
        );
    }
  }
  @Controller('/__life')
  class Probe {
    constructor(@inject(Resource) readonly resource: Resource) {}
    @Route('post', '', {
      summary: 'open real resource',
      responses: { 200: { description: 'ok', schema: z.unknown() } },
    })
    async open(ctx: Context) {
      await this.resource.open();
      ctx.ok({ ready: this.resource.server.listening });
    }
  }
  @Controller('/__broken')
  class Broken {
    constructor() {
      throw new Error('expected constructor failure');
    }
  }
  @Controller('')
  class InvalidRoute {
    @Route('head', '/health', {
      summary: 'invalid',
      responses: { 200: { description: 'ok', schema: z.string() } },
    })
    handle(ctx: Context) {
      ctx.body = '';
    }
  }
  const parent = container.createChildContainer();
  parent.register(Resource, { useClass: Resource }, { lifecycle: Lifecycle.ContainerScoped });
  parent.register('parent-marker', { useValue: 'alive' });
  let externalDisposals = 0;
  const external = {
    dispose() {
      externalDisposals++;
    },
  };
  parent.registerInstance('external', external);
  const apps: ReturnType<typeof createApp>[] = [];
  const evidence: unknown[] = [];
  let passed = false;
  try {
    for (const fails of [true, false]) {
      apps.push(
        createApp({
          container: parent,
          additionalControllers: [Probe],
          web: {
            renderPage: async () => '',
            close: () => {
              if (fails) throw new Error('expected web cleanup failure');
              return Promise.resolve();
            },
          },
        })
      );
      const response = await request(apps.at(-1)!.callback()).post('/__life');
      expect(response.body).toMatchObject({ code: 0, data: { ready: true } });
    }
    expect(instances).toHaveLength(2);
    expect(instances[0]).not.toBe(instances[1]);
    const first = await Promise.allSettled([disposeApp(apps[0]), disposeApp(apps[0])]);
    expect(first.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(instances[0].server.listening).toBe(false);
    expect(instances[0].count).toBe(1);
    expect(instances[1].server.listening).toBe(true);
    expect((await request(apps[1].callback()).get('/health')).body.code).toBe(0);
    await Promise.all([disposeApp(apps[1]), disposeApp(apps[1])]);
    expect(instances[1].count).toBe(1);
    expect(instances[1].server.listening).toBe(false);
    expect(parent.resolve('parent-marker')).toBe('alive');
    expect(parent.resolve('external')).toBe(external);
    expect(externalDisposals).toBe(0);
    let failedWebClosed = 0;
    const web = {
      renderPage: async () => '',
      close: async () => {
        failedWebClosed++;
      },
    };
    expect(() =>
      createApp({ container: parent, additionalControllers: [Probe, InvalidRoute], web })
    ).toThrow(/HEAD|重复/);
    await expect.poll(() => failedWebClosed).toBe(1);
    // 路由预检查失败不能先创建后续 Controller 的资源。
    expect(instances).toHaveLength(2);
    expect(() =>
      createApp({ container: parent, additionalControllers: [Probe, Broken], web })
    ).toThrow(/constructor failure/);
    await expect.poll(() => instances[2]?.count).toBe(1);
    expect(failedWebClosed).toBe(2);
    evidence.push({
      first: first.map((result) => result.status),
      resources: instances.map((r) => ({ count: r.count, listening: r.server.listening })),
      parentAlive: true,
      externalDisposals,
      failedWebClosed,
    });
    passed = true;
  } finally {
    await Promise.allSettled(apps.map((app) => disposeApp(app)));
    // 红灯阶段也必须回收实际 TCP 资源，不依赖待修复实现。
    await Promise.all(
      instances.map(async ({ server }: { server: Server }) => {
        if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
      })
    );
    await parent.dispose();
    await mkdir('artifacts/e2e/lifecycle', { recursive: true });
    await writeFile(
      'artifacts/e2e/lifecycle/lifecycle-contract.json',
      JSON.stringify(
        {
          complete: true,
          results: [{ id: 'LIFE-001', passed }],
          evidence,
          replay: 'pnpm exec vitest run tests/lifecycle.e2e.test.ts',
        },
        null,
        2
      )
    );
  }
});
