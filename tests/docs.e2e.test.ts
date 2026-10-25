import 'reflect-metadata';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rmdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Context } from 'koa';
import request from 'supertest';
import { container, inject } from 'tsyringe';
import { afterAll, describe, expect, it } from 'vitest';
import z from 'zod';

import { createApp, disposeApp } from '../src/app/index';
import { Controller, Route } from '../src/http/decorators';
import { Database } from '../src/db/Database';
import { createTestDatabase } from './helpers/database';

const artifactDirectory = path.resolve('artifacts/e2e');
const exchanges: unknown[] = [];
const results: { name: string; passed: boolean; error?: string }[] = [];
let document: Record<string, any>;

// 工件保留原始输入与业务输出，仅规范化动态健康检查时间，便于重复比较。
function normalize(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value).replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<timestamp>')
  );
}

function scenario(name: string, run: () => Promise<void>, timeout = 30_000) {
  it(
    name,
    async () => {
      try {
        await run();
        results.push({ name, passed: true });
      } catch (error) {
        results.push({ name, passed: false, error: String(error) });
        throw error;
      }
    },
    timeout
  );
}

const app = createApp({ docsEnabled: true });
const client = request(app.callback());
async function exchange(
  method: 'get' | 'post' | 'put' | 'head' | 'options',
  url: string,
  body?: object
) {
  const req = client[method](url);
  const response = await (body ? req.send(body) : req);
  exchanges.push(
    normalize({
      method,
      url,
      request: body,
      status: response.status,
      response: response.type === 'application/json' ? response.body : response.text,
      allow: response.headers.allow,
    })
  );
  return response;
}

const greetingToken = Symbol('test greeting');
@Controller('/__e2e')
class ProbeController {
  constructor(@inject(greetingToken) private readonly greeting: string) {}

  @Route('post', '/items/:id', {
    summary: '仅测试：路径、查询、转换与注入组合',
    request: z.object({
      params: z.object({ id: z.string().min(1) }),
      query: z.object({ view: z.enum(['full', 'short']).default('short') }),
      body: z.object({
        labels: z
          .string()
          .transform((value) => value.split(','))
          .pipe(z.array(z.string())),
      }),
    }),
    responses: {
      200: {
        description: '组合结果',
        schema: z.object({
          code: z.literal(0),
          msg: z.string(),
          data: z.object({
            greeting: z.string(),
            id: z.string(),
            view: z.string(),
            labels: z.array(z.string()),
          }),
        }),
      },
    },
  })
  async item(ctx: Context) {
    const { params, query, body } = ctx.state.validated as {
      params: { id: string };
      query: { view: string };
      body: { labels: string[] };
    };
    ctx.ok({ greeting: this.greeting, id: params.id, view: query.view, labels: body.labels });
  }
}

/** 在独立进程中加载真实启动配置，避免环境变量、模块缓存与容器相互污染。 */
async function withEnvironment(
  environment: Record<string, string | undefined>,
  run: (url: string) => Promise<void>
) {
  const env: NodeJS.ProcessEnv = { ...process.env, JWT_SECRET: 'e2e-only-not-a-production-secret', ...environment };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  const workingDirectory = await mkdtemp(path.join(tmpdir(), 'koa-docs-e2e-'));
  // 转译器先在项目目录完成加载，再切换到空目录，避免 dotenv 读取开发者的本地配置。
  const source = `process.chdir(${JSON.stringify(workingDirectory)});const {app}=require(${JSON.stringify(path.resolve('src/app/index.ts'))});app.listen(0,"127.0.0.1",function(){console.log("E2E_PORT:"+this.address().port)});`;
  const child: ChildProcess = spawn(
    process.execPath,
    ['-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register', '-e', source],
    { env, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let output = '';
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Server startup timeout: ${output}`)),
        15_000
      );
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited ${code}: ${output}`));
      });
      child.stderr!.on('data', (data) => {
        output += data.toString();
      });
      child.stdout!.on('data', (data) => {
        output += data.toString();
        const match = output.match(/E2E_PORT:(\d+)/);
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
    });
    await run(`http://127.0.0.1:${port}`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rmdir(workingDirectory);
  }
}

describe('接口文档、注入与校验 E2E', () => {
  scenario('DOC-001 完整 OpenAPI 定义与本地 Swagger 页面资源一致', async () => {
    const response = await exchange('get', '/openapi.json');
    expect(response.status).toBe(200);
    expect(response.type).toBe('application/json');
    document = response.body;
    expect(document.openapi).toBe('3.1.0');
    expect(document.code).toBeUndefined();
    expect(Object.keys(document.paths).sort()).toEqual([
      '/',
      '/api/todos',
      '/api/todos/{id}',
      '/docs',
      '/health',
      '/openapi.json',
      '/validate',
    ]);
    expect(document.paths['/'].get.responses['200'].content['text/html'].schema).toMatchObject({
      type: 'string',
    });
    const operation = document.paths['/validate'].post;
    const input = operation.requestBody.content['application/json'].schema;
    expect(input.properties.ids.type).toBe('string');
    expect(input.required).toEqual(expect.arrayContaining(['username', 'ids']));
    expect(input.required).not.toContain('age');
    expect(input.properties.age.default).toBe(1);
    expect(input.properties.age.type).toBeUndefined();
    expect(operation.responses['400']).toBeUndefined();
    const responseSchema = operation.responses['200'].content['application/json'].schema;
    const success = responseSchema.anyOf.find((entry: any) => entry.properties.code.const === 0);
    expect(success.properties.data.properties.body.properties.ids).toMatchObject({
      type: 'array',
      items: { type: 'number' },
    });
    expect(success.properties.data.properties.rawBody.additionalProperties).not.toBe(false);
    const html = await exchange('get', '/docs');
    expect(html.status).toBe(200);
    expect(html.type).toBe('text/html');
    expect(html.text).toContain('/openapi.json');
    expect(html.text).toContain('SwaggerUIBundle');
    const assets = [...html.text.matchAll(/(?:src|href)="(\/docs\/[^\"]+)"/g)].map(
      (match) => match[1]
    );
    expect(assets.length).toBeGreaterThanOrEqual(2);
    for (const asset of assets) {
      const resource = await client.get(asset);
      expect(resource.status).toBe(200);
      expect(resource.text.length).toBeGreaterThan(100);
      exchanges.push({
        method: 'get',
        url: asset,
        status: resource.status,
        bytes: resource.text.length,
      });
    }
    expect(html.text).not.toMatch(/(?:src|href)="https?:/);
  });

  scenario(
    'DOC-002 转换、默认值、额外字段、宽松边界与非法输入符合文档',
    async () => {
      const original = { username: 'alice', age: '2', ids: '1,,3', extra: 'kept' };
      const transformed = await exchange('post', '/validate', original);
      expect(transformed.status).toBe(200);
      expect(transformed.body).toEqual({
        code: 0,
        msg: 'success',
        data: { rawBody: original, body: { username: 'alice', age: 2, ids: [1, 0, 3] } },
      });
      const defaults = await exchange('post', '/validate', { username: 'alice', ids: '' });
      expect(defaults.body.data.body).toEqual({ username: 'alice', age: 1, ids: [0] });
      expect(defaults.body.data.rawBody).not.toHaveProperty('age');
      const permissive = await exchange('post', '/validate', {
        username: 'alice',
        age: true,
        ids: '-1,2.5',
      });
      expect(permissive.body.data.body).toEqual({ username: 'alice', age: 1, ids: [-1, 2.5] });
      for (const invalid of [
        { username: 'ab', age: 2, ids: '1' },
        { username: 'alice', age: 'invalid', ids: '1' },
        { username: 'alice', ids: '1,invalid' },
      ]) {
        const rejected = await exchange('post', '/validate', invalid);
        expect(rejected.status).toBe(200);
        expect(rejected.body).toMatchObject({ code: 400, data: null });
        expect(rejected.body.msg).toEqual(expect.any(String));
      }
    }
  );

  scenario('DOC-003 MySQL 待办经 SSR 输出且健康、未知路由及 HTTP 方法保持兼容', async () => {
    const database = await createTestDatabase('docs-home');
    const scope = container.createChildContainer();
    scope.registerInstance(Database, new Database(database.config));
    let homeApp: ReturnType<typeof createApp> | undefined;
    try {
      homeApp = createApp({ container: scope, docsEnabled: true });
      const frontend = request(homeApp.callback());
      const created = await frontend.post('/api/todos').send({ title: '文档契约 <SSR> & 中文' });
      expect(created.body.code).toBe(0);
      const completed = await frontend
        .patch(`/api/todos/${created.body.data.id}`)
        .send({ completed: true });
      expect(completed.body).toMatchObject({ code: 0, data: { completed: true } });
      const home = await frontend.get('/');
      expect(home.status).toBe(200);
      expect(home.type).toBe('text/html');
      expect(home.text).toContain('文档契约 &lt;SSR&gt; &amp; 中文');
      expect(home.text).toMatch(/<script\b[^>]*\bsrc="\/assets\/[^\"]+\.js"/);
      expect(home.text).toContain('type="module"');
      expect(home.text).not.toContain('Hello World！ ');
      exchanges.push(normalize({
        scenario: 'DOC-003',
        method: 'get',
        url: '/',
        setup: { create: created.body, complete: completed.body },
        status: home.status,
        contentType: home.type,
        response: home.text,
      }));
    } finally {
      try {
        if (homeApp) await disposeApp(homeApp);
      } finally {
        try {
          await scope.dispose();
        } finally {
          await database.close();
        }
      }
    }
    const health = await exchange('get', '/health');
    expect(health.body).toMatchObject({
      code: 0,
      data: { status: 'ok', timestamp: expect.any(String) },
    });
    const missing = await exchange('get', '/missing');
    expect(missing.status).toBe(200);
    expect(missing.body).toEqual({ code: 404, msg: 'Not Found', data: null });
    const wrongMethod = await exchange('put', '/health');
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.allow).toBe('HEAD, GET');
    const head = await exchange('head', '/health');
    expect(head.status).toBe(200);
    expect(head.text).toBeUndefined();
    const options = await exchange('options', '/health');
    expect(options.status).toBe(200);
    expect(options.headers.allow).toBe('HEAD, GET');
  }, 180_000);

  scenario(
    'DOC-004 隔离容器保留方法 this 且路径、查询和请求体验证与文档一致',
    async () => {
      for (const greeting of ['first application', 'second application']) {
        const scope = container.createChildContainer();
        scope.register(greetingToken, { useValue: greeting });
        const fixture = request(
          createApp({
            docsEnabled: true,
            additionalControllers: [ProbeController],
            container: scope,
          }).callback()
        );
        const response = await fixture
          .post('/__e2e/items/sku-42?view=full')
          .send({ labels: 'red,blue' });
        expect(response.body.data).toEqual({
          greeting,
          id: 'sku-42',
          view: 'full',
          labels: ['red', 'blue'],
        });
        const invalid = await fixture
          .post('/__e2e/items/sku-42?view=invalid')
          .send({ labels: 'red,blue' });
        expect(invalid.body.code).toBe(400);
        const spec = (await fixture.get('/openapi.json')).body;
        const operation = spec.paths['/__e2e/items/{id}'].post;
        expect(operation.parameters).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: 'id', in: 'path', required: true }),
            expect.objectContaining({ name: 'view', in: 'query', required: false }),
          ])
        );
        expect(
          operation.requestBody.content['application/json'].schema.properties.labels.type
        ).toBe('string');
        exchanges.push(
          normalize({
            fixture: greeting,
            status: response.status,
            response: response.body,
            parameters: operation.parameters,
          })
        );
        await scope.dispose();
      }
      expect((await client.get('/openapi.json')).body.paths['/__e2e/items/{id}']).toBeUndefined();
    }
  );

  scenario(
    'DOC-005 重复路由、资源冲突与不可转换 Schema 在启动时失败',
    async () => {
      @Controller('')
      class DuplicateController {
        @Route('get', '/health', {
          summary: 'duplicate',
          responses: { 200: { description: 'text', schema: z.string() } },
        })
        async health(ctx: Context) {
          ctx.body = 'duplicate';
        }
      }
      @Controller('')
      class CaseDuplicateController {
        @Route('get', '/HEALTH', {
          summary: 'case insensitive duplicate',
          responses: { 200: { description: 'text', schema: z.string() } },
        })
        async health(ctx: Context) {
          ctx.body = 'duplicate';
        }
      }
      @Controller('/__e2e')
      class ParameterDuplicateController {
        @Route('post', '/items/:otherId', {
          summary: 'same path pattern',
          responses: { 200: { description: 'text', schema: z.string() } },
        })
        async item(ctx: Context) {
          ctx.body = 'duplicate';
        }
      }
      @Controller('/docs')
      class AssetDuplicateController {
        @Route('get', '/swagger-ui-bundle.js', {
          summary: 'asset collision',
          responses: { 200: { description: 'text', schema: z.string() } },
        })
        async asset(ctx: Context) {
          ctx.body = 'duplicate';
        }
      }
      @Controller('')
      class UnsupportedController {
        @Route('get', '/unsupported', {
          summary: 'unsupported',
          responses: { 200: { description: 'date', schema: z.date() } },
        })
        async date(ctx: Context) {
          ctx.body = new Date();
        }
      }
      expect(() => createApp({ additionalControllers: [DuplicateController] })).toThrow(
        /duplicate|重复/i
      );
      expect(() => createApp({ additionalControllers: [CaseDuplicateController] })).toThrow(
        /duplicate|重复/i
      );
      expect(() =>
        createApp({ docsEnabled: true, additionalControllers: [AssetDuplicateController] })
      ).toThrow(/duplicate|重复/i);
      const scope = container.createChildContainer();
      scope.register(greetingToken, { useValue: 'collision check' });
      expect(() =>
        createApp({
          container: scope,
          additionalControllers: [ProbeController, ParameterDuplicateController],
        })
      ).toThrow(/duplicate|重复/i);
      expect(() => createApp({ additionalControllers: [UnsupportedController] })).toThrow();
      expect(() =>
        createApp({ docsEnabled: false, additionalControllers: [UnsupportedController] })
      ).toThrow();
    }
  );

  scenario('DOC-006 环境默认值与显式开关共同控制文档和资源可见性', async () => {
    for (const [environment, enabled] of [
      [{ ENV: 'development', API_DOCS_ENABLED: undefined }, true],
      [{ ENV: 'production', API_DOCS_ENABLED: undefined }, false],
      [{ ENV: 'production', API_DOCS_ENABLED: 'true' }, true],
      [{ ENV: 'development', API_DOCS_ENABLED: 'false' }, false],
    ] as const) {
      await withEnvironment(environment, async (url) => {
        for (const route of ['/docs', '/openapi.json', '/docs/swagger-ui.css']) {
          const response = await fetch(`${url}${route}`);
          expect(response.status).toBe(200);
          if (enabled) {
            if (route === '/openapi.json') expect((await response.json()).openapi).toBe('3.1.0');
            else if (route === '/docs') {
              expect(response.headers.get('content-type')).toContain('text/html');
              expect(await response.text()).toContain('SwaggerUIBundle');
            } else {
              expect(response.headers.get('content-type')).toContain('text/css');
              expect((await response.text()).length).toBeGreaterThan(100);
            }
          } else expect(await response.json()).toEqual({ code: 404, msg: 'Not Found', data: null });
          exchanges.push({
            environment,
            route,
            enabled,
            status: response.status,
            contentType: response.headers.get('content-type'),
          });
        }
        expect((await (await fetch(`${url}/health`)).json()).data.status).toBe('ok');
      });
    }
  });

  scenario('DOC-007 自动 HEAD 冲突与参数错配在两种文档开关下拒绝，正常方法与转换不变', async () => {
    const responses = { 200: { description: 'probe', schema: z.string() } };
    @Controller('')
    class HiddenHead {
      @Route('head', '/health', { summary: 'hidden HEAD', responses })
      handle(ctx: Context) { ctx.body = 'unreachable'; }
    }
    @Controller('/__mismatch')
    class MismatchedParams {
      @Route('get', '/:id', {
        summary: 'mismatched parameter', responses,
        request: z.object({ params: z.object({ otherId: z.string() }) }),
      })
      handle(ctx: Context) { ctx.body = 'unreachable'; }
    }
    for (const docsEnabled of [true, false]) {
      expect(() => createApp({ docsEnabled, additionalControllers: [HiddenHead] })).toThrow(/重复|HEAD/);
      expect(() => createApp({ docsEnabled, additionalControllers: [MismatchedParams] })).toThrow(/params|参数/);
      const fixture = createApp({ docsEnabled });
      try {
        const http = request(fixture.callback());
        const head = await http.head('/health');
        const options = await http.options('/health');
        const transformed = await http.post('/validate').send({ username: 'alice', ids: '1,,3' });
        expect(head.status).toBe(200);
        expect(head.text).toBeUndefined();
        expect(options.headers.allow).toBe('HEAD, GET');
        expect(transformed.body.data.body).toEqual({ username: 'alice', age: 1, ids: [1, 0, 3] });
        exchanges.push({ scenario: 'DOC-007', docsEnabled, head: head.status, allow: options.headers.allow, transformed: transformed.body });
      } finally { await disposeApp(fixture); }
    }
  });
});

afterAll(async () => {
  // 定向运行同样产出可核对工件；complete 标记本次是否覆盖了全部文档验收场景。
  document ??= (await client.get('/openapi.json')).body;
  await mkdir(artifactDirectory, { recursive: true });
  await writeFile(
    path.join(artifactDirectory, 'openapi.json'),
    JSON.stringify(document, null, 2) + '\n'
  );
  await writeFile(
    path.join(artifactDirectory, 'http-contract.json'),
    JSON.stringify(
      { command: 'pnpm test', complete: results.length === 7, results, exchanges },
      null,
      2
    ) + '\n'
  );
  await writeFile(
    path.join(artifactDirectory, 'README.md'),
    '# E2E 验收工件\n\n在项目根目录运行 `pnpm install --frozen-lockfile`，启用 Docker 后运行 `pnpm test` 重建本目录。\n\n- `openapi.json`：实际 HTTP 返回的接口定义。\n- `http-contract.json`：请求、规范化响应、场景断言结果；完整验收要求 `complete` 和所有 `passed` 为 true。\n\nDOC-003 使用独占 MySQL 8.4 验证数据经过 SSR 输出；定向执行该场景前先运行 `pnpm compile`。其余 DOC 场景不启动数据库。测试子进程使用临时端口及固定测试 JWT_SECRET，并隔离本地 .env；动态时间戳规范化为 `<timestamp>`。\n'
  );
  expect(
    JSON.parse(await readFile(path.join(artifactDirectory, 'openapi.json'), 'utf8'))
  ).toHaveProperty('openapi', '3.1.0');
  expect(
    JSON.parse(await readFile(path.join(artifactDirectory, 'http-contract.json'), 'utf8')).results
      .length
  ).toBeGreaterThan(0);
  await disposeApp(app);
});
