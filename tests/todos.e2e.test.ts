import 'reflect-metadata';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type Koa from 'koa';
import request from 'supertest';
import { container } from 'tsyringe';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp, disposeApp } from '../src/app/index';
import { Database } from '../src/db/Database';
import { createTestDatabase } from './helpers/database';

const results: { name: string; passed: boolean; error?: string }[] = [];
const exchanges: unknown[] = [];
const finalStates: unknown[] = [];
const artifactDirectory = path.resolve('artifacts/e2e/todos');

function scenario(name: string, run: () => Promise<void>) {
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
    300_000
  );
}

function makeApp(config: ConstructorParameters<typeof Database>[0]) {
  const scope = container.createChildContainer();
  scope.registerInstance(Database, new Database(config));
  return createApp({ container: scope, docsEnabled: true });
}

async function exchange(
  app: Koa,
  method: 'get' | 'post' | 'patch' | 'delete',
  url: string,
  body?: object
) {
  const pending = request(app.callback())[method](url);
  const response = await (body === undefined ? pending : pending.send(body));
  exchanges.push({ method, url, request: body, status: response.status, response: response.body });
  expect(response.status).toBe(200);
  return response;
}

describe('MySQL 待办 HTTP E2E', () => {
  scenario('TODO-001 真实迁移后的 CRUD、校验与应用重建持久化形成完整链路', async () => {
    const database = await createTestDatabase('todo_persistence');
    let app: Koa | undefined;
    try {
      app = makeApp(database.config);
      const title = '计划 </script><script>window.__injected=true</script> & 中文';
      const first = (await exchange(app, 'post', '/api/todos', { title: `  ${title}  ` })).body
        .data;
      expect(first).toMatchObject({ id: expect.any(Number), title, completed: false });
      expect(first.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
      expect(first.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
      const second = (await exchange(app, 'post', '/api/todos', { title: '待删除项' })).body.data;
      const listed = (await exchange(app, 'get', '/api/todos')).body;
      expect(listed.code).toBe(0);
      expect(listed.data.map((todo: { id: number }) => todo.id)).toEqual([second.id, first.id]);

      for (const body of [{ title: '   ' }, { title: '字'.repeat(201) }, { title: 12 }]) {
        expect((await exchange(app, 'post', '/api/todos', body)).body).toMatchObject({
          code: 400,
          data: null,
        });
      }
      for (const id of ['0', '-1', '1.5', 'not-an-id', '9007199254740992']) {
        expect(
          (await exchange(app, 'patch', `/api/todos/${id}`, { completed: true })).body.code
        ).toBe(400);
      }
      for (const body of [{}, { extra: true }, { title: '' }, { completed: 'true' }]) {
        expect((await exchange(app, 'patch', `/api/todos/${first.id}`, body)).body.code).toBe(400);
      }
      const updated = (
        await exchange(app, 'patch', `/api/todos/${first.id}`, {
          title: '  已校验的中文待办  ',
          completed: true,
        })
      ).body.data;
      expect(updated).toMatchObject({
        ...first,
        title: '已校验的中文待办',
        completed: true,
        updatedAt: expect.any(String),
      });
      expect((await exchange(app, 'delete', `/api/todos/${second.id}`)).body).toEqual({
        code: 0,
        msg: 'success',
        data: null,
      });
      expect(
        (await exchange(app, 'patch', `/api/todos/${second.id}`, { completed: true })).body.code
      ).toBe(404);
      expect((await exchange(app, 'delete', `/api/todos/${second.id}`)).body.code).toBe(404);

      await disposeApp(app);
      app = makeApp(database.config);
      const persisted = (await exchange(app, 'get', '/api/todos')).body.data;
      expect(persisted).toEqual([updated]);
      const afterFailure = (await exchange(app, 'post', '/api/todos', { title: '失败后继续工作' }))
        .body.data;
      expect(afterFailure.title).toBe('失败后继续工作');
      finalStates.push({
        scenario: 'TODO-001',
        todos: (await exchange(app, 'get', '/api/todos')).body.data,
      });
    } finally {
      try {
        if (app) await disposeApp(app);
      } finally {
        await database.close();
      }
    }
  });

  scenario('TODO-002 两应用使用独立真实数据库且 OpenAPI 包含完整待办契约', async () => {
    const firstDatabase = await createTestDatabase('todo_first');
    let secondDatabase: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
    let firstApp: Koa | undefined;
    let secondApp: Koa | undefined;
    try {
      secondDatabase = await createTestDatabase('todo_second');
      firstApp = makeApp(firstDatabase.config);
      secondApp = makeApp(secondDatabase.config);
      const first = (await exchange(firstApp, 'post', '/api/todos', { title: '第一库' })).body.data;
      const second = (await exchange(secondApp, 'post', '/api/todos', { title: '第二库' })).body
        .data;
      expect(first.id).toBe(second.id);
      await exchange(firstApp, 'patch', `/api/todos/${first.id}`, { completed: true });
      expect((await exchange(secondApp, 'get', '/api/todos')).body.data).toEqual([second]);
      expect((await exchange(firstApp, 'get', '/api/todos')).body.data[0]).toMatchObject({
        title: '第一库',
        completed: true,
      });
      const spec = (await exchange(firstApp, 'get', '/openapi.json')).body;
      expect(spec.paths['/api/todos']).toHaveProperty('get');
      expect(spec.paths['/api/todos']).toHaveProperty('post');
      expect(spec.paths['/api/todos/{id}']).toHaveProperty('patch');
      expect(spec.paths['/api/todos/{id}']).toHaveProperty('delete');
      expect(spec.paths['/api/todos/{id}'].patch.parameters).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ in: 'path', name: 'id', required: true }),
        ])
      );
      const response =
        spec.paths['/api/todos'].get.responses['200'].content['application/json'].schema;
      expect(
        response.anyOf.find((branch: any) => branch.properties.code.const === 0).properties.data
          .type
      ).toBe('array');
      finalStates.push({
        scenario: 'TODO-002',
        first: (await exchange(firstApp, 'get', '/api/todos')).body.data,
        second: (await exchange(secondApp, 'get', '/api/todos')).body.data,
      });
    } finally {
      try {
        await Promise.all([firstApp && disposeApp(firstApp), secondApp && disposeApp(secondApp)]);
      } finally {
        await Promise.all([firstDatabase.close(), secondDatabase?.close()]);
      }
    }
  });
});

afterAll(async () => {
  await mkdir(artifactDirectory, { recursive: true });
  const contract = JSON.stringify(
    {
      command: 'pnpm exec vitest run tests/todos.e2e.test.ts',
      complete: results.length === 2,
      results,
      exchanges,
      finalStates,
    },
    null,
    2
  ).replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<timestamp>');
  await writeFile(path.join(artifactDirectory, 'todos-contract.json'), `${contract}\n`);
  await writeFile(
    path.join(artifactDirectory, 'README.md'),
    '# 待办数据库验收\n\n先启动 Docker，再执行 `pnpm exec vitest run tests/todos.e2e.test.ts`。测试自动启动独立 MySQL 8.4 容器、运行版本化迁移，并在结束时清理测试库和连接。`todos-contract.json` 记录 HTTP 请求响应、最终持久化数据及场景断言；完整验收要求 complete 和全部 passed 为 true。\n'
  );
});
