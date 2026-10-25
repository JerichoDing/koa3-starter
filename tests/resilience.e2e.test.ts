import 'reflect-metadata';
import net, { type Socket } from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { container } from 'tsyringe';
import request from 'supertest';
import { afterAll, expect, it } from 'vitest';
import { createApp, disposeApp } from '../src/app/index';
import { Database } from '../src/db/Database';
import { Logger } from '../src/logging/Logger';
import { createTestDatabase } from './helpers/database';
import { cleanup } from './helpers/cleanup';

// 先记录失败方式：断线误报空列表、异常泄露连接信息、重复日志、旧池不能恢复、
// HTML 与 JSON 错误混淆、失败请求误写数据、关闭应用后连接泄漏。
const results: { id: string; passed: boolean; error?: string }[] = [];
const exchanges: unknown[] = [];
class CapturingLogger extends Logger {
  errors: unknown[][] = [];
  override error(...args: unknown[]) { this.errors.push(args); }
  override info() {}
}

it('RES-001 真实 MySQL 断线、页面/API 故障、恢复与独立渲染故障', async () => {
  const database = await createTestDatabase('resilience');
  const sockets = new Set<Socket>();
  const proxy = net.createServer((socket) => {
    const upstream = net.connect(database.config.port, database.config.host);
    sockets.add(socket); sockets.add(upstream);
    socket.pipe(upstream).pipe(socket);
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => { sockets.delete(socket); upstream.destroy(); });
    upstream.on('close', () => { sockets.delete(upstream); socket.destroy(); });
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const port = (proxy.address() as net.AddressInfo).port;
  const scope = container.createChildContainer();
  const logger = new CapturingLogger();
  scope.registerInstance(Logger, logger);
  scope.registerInstance(Database, new Database({ ...database.config, host: '127.0.0.1', port }));
  const app = createApp({ container: scope });
  const client = request(app.callback());
  let renderingApp: ReturnType<typeof createApp> | undefined;
  try {
    const created = await client.post('/api/todos').send({ title: '故障恢复后仍应存在' });
    expect(created.body.code).toBe(0);
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    const failedPage = await client.get('/');
    const failedApi = await client.post('/api/todos').send({ title: '断线期间不能写入' });
    exchanges.push({ stage: 'disconnected', page: { status: failedPage.status, html: failedPage.text }, api: failedApi.body });
    expect(failedPage.status).toBe(503);
    expect(failedPage.type).toBe('text/html');
    expect(failedPage.text).toContain('重试');
    expect(failedApi.status).toBe(200);
    expect(failedApi.body).toMatchObject({ code: 500, data: null });
    expect(`${failedPage.text}${JSON.stringify(failedApi.body)}`).not.toMatch(/ECONNREFUSED|SELECT|INSERT|password|stack/i);
    expect(logger.errors).toHaveLength(2);
    expect((await client.get('/health')).body.data.status).toBe('ok');
    expect((await client.post('/validate').send({ username: 'alice', ids: '1,,3' })).body.data.body).toMatchObject({ age: 1, ids: [1, 0, 3] });
    await new Promise<void>((resolve) => proxy.listen(port, '127.0.0.1', resolve));
    const recovered = await client.get('/api/todos');
    expect(recovered.body.code).toBe(0);
    expect(recovered.body.data.map((todo: { title: string }) => todo.title)).toEqual(['故障恢复后仍应存在']);
    const page = await client.get('/');
    expect(page.status).toBe(200);
    expect(page.text).toContain('故障恢复后仍应存在');
    exchanges.push({ stage: 'recovered', todos: recovered.body.data, status: page.status });

    const renderingScope = container.createChildContainer();
    renderingScope.registerInstance(Database, new Database(database.config));
    renderingScope.registerInstance(Logger, logger);
    renderingApp = createApp({ container: renderingScope, web: { renderPage: async () => { throw new Error('private renderer detail'); } } });
    const renderFailure = await request(renderingApp.callback()).get('/');
    expect(renderFailure.status).toBe(500);
    expect(renderFailure.type).toBe('text/html');
    expect(renderFailure.text).not.toContain('private renderer detail');
    expect(logger.errors).toHaveLength(3);
    results.push({ id: 'RES-001', passed: true });
  } catch (error) {
    results.push({ id: 'RES-001', passed: false, error: String(error) });
    throw error;
  } finally {
    await cleanup(
      () => disposeApp(app),
      async () => { if (renderingApp) await disposeApp(renderingApp); },
      async () => {
        for (const socket of sockets) socket.destroy();
        if (proxy.listening) await new Promise<void>((resolve) => proxy.close(() => resolve()));
      },
      () => database.close()
    );
  }
}, 180_000);

afterAll(async () => {
  const directory = path.resolve('artifacts/e2e/resilience');
  await mkdir(directory, { recursive: true });
  const artifact = JSON.parse(JSON.stringify({ complete: results.length === 1, passed: results.length === 1 && results.every((r) => r.passed), results, exchanges }).replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<timestamp>'));
  await writeFile(path.join(directory, 'resilience-contract.json'), JSON.stringify(artifact, null, 2) + '\n');
  await writeFile(path.join(directory, 'README.md'), '重跑：先执行 pnpm compile，再执行 pnpm exec vitest run tests/resilience.e2e.test.ts。需要 Docker/MySQL 镜像；使用隔离容器，通过 TCP 代理中断真实连接，结束后关闭应用、连接与容器。\n');
});
