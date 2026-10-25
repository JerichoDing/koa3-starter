import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { connect } from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import { createTestDatabase } from './helpers/database';
import { cleanup } from './helpers/cleanup';

const project = path.resolve('.');
const directory = path.join(project, 'artifacts/e2e/fullstack');
const results: { id: string; passed: boolean; error?: string }[] = [];
const exchanges: unknown[] = [];
const logs: { id: string; stdout: string; stderr: string }[] = [];
const temporaryDirectories: string[] = [];
let database: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let browser: Browser | undefined;

/** 规范化可变环境信息，保留真实输入、响应、资源摘要和断言结果。 */
function normalize(value: string) {
  for (const temporary of temporaryDirectories) value = value.replaceAll(temporary, '<temporary>');
  return value.replaceAll(project, '<project>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<timestamp>')
    .replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:<port>')
    .replace(/\b\d+(?:\.\d+)?ms\b/g, '<duration>ms')
    .replace(/\(node:\d+\)/g, '(node:<pid>)');
}

/** 每个进程在空目录启动，纯 Node 加载 dist；结束时由 disposeApp 释放连接池。 */
async function startServer(id: string, devWebRoot?: string) {
  if (!database) database = await createTestDatabase('fullstack');
  const workingDirectory = await mkdtemp(path.join(tmpdir(), 'koa-fullstack-'));
  temporaryDirectories.push(workingDirectory);
  const record = { id, stdout: '', stderr: '' };
  logs.push(record);
  const env: NodeJS.ProcessEnv = {
    ...process.env, ...database.env, JWT_SECRET: 'fullstack-e2e-only-secret',
    JWT_EXPIRES_IN: '2h', PORT: '3000', ENV: devWebRoot ? 'development' : 'production',
    FORCE_COLOR: '0', API_DOCS_ENABLED: 'false',
  };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const script = `
    const { createApp, disposeApp } = require(${JSON.stringify(path.join(project, 'dist/app/index.js'))});
    const app = createApp();
    const server = app.listen(0, '127.0.0.1', () => console.log('FULLSTACK_PORT:' + server.address().port));
    process.once('SIGTERM', () => server.close(async () => { await disposeApp(app); process.exit(0); }));
  `;
  let child: ChildProcess;
  if (devWebRoot) {
    env.KOA_WEB_ROOT = devWebRoot;
    env.KOA_DEV_EPHEMERAL = 'true';
    env.TS_NODE_PROJECT = path.join(project, 'tsconfig.json');
    child = spawn(process.execPath, [
      '-r', path.join(project, 'node_modules/ts-node/register'),
      '-r', path.join(project, 'node_modules/tsconfig-paths/register'),
      path.join(project, 'scripts/dev.mjs'),
    ], { cwd: workingDirectory, env, stdio: ['ignore', 'pipe', 'pipe'] });
  } else {
    child = spawn(process.execPath, ['-e', script], {
      cwd: workingDirectory, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  child.stdout!.on('data', (chunk) => { record.stdout += chunk.toString(); });
  child.stderr!.on('data', (chunk) => { record.stderr += chunk.toString(); });
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const ready = new Promise<string>((resolve, reject) => {
    child.once('error', reject);
    child.stdout!.on('data', () => {
      const match = record.stdout.match(/(?:FULLSTACK_PORT:|http:\/\/127\.0\.0\.1:)(\d+)/);
      if (match) resolve(`http://127.0.0.1:${match[1]}`);
    });
    void closed.then(() => reject(new Error(`服务提前退出：${record.stderr}`)));
  });
  async function close() {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 8_000);
    try { await closed; } finally { clearTimeout(timer); }
    if (child.exitCode !== 0) throw new Error(`服务未正常清理：${record.stderr}`);
  }
  const timer = setTimeout(() => child.kill('SIGTERM'), 40_000);
  try { return { url: await ready, close }; }
  catch (error) { await close().catch(() => undefined); throw error; }
  finally { clearTimeout(timer); }
}

async function request(url: string, route: string, method = 'GET', body?: unknown) {
  const response = await fetch(`${url}${route}`, {
    method, signal: AbortSignal.timeout(10_000),
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const contentType = response.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? JSON.parse(text) : undefined;
  exchanges.push({ route, method, input: body, status: response.status, contentType,
    ...(route.startsWith('/assets/')
      ? { bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') }
      : { response: data ?? text }),
  });
  return { response, text, data };
}

async function readyBrowser() {
  if (!browser) {
    try { browser = await chromium.launch({ headless: true }); }
    catch (error) { throw new Error('缺少可用 Chromium；运行 pnpm exec playwright install chromium 后重试。', { cause: error }); }
  }
  return browser;
}

/** Playwright 原生 locator 等待配合真实服务器，避免固定 sleep 掩盖交互时序问题。 */
async function waitForText(page: Page, title: string) {
  await page.getByText(title, { exact: true }).waitFor();
}

function scenario(id: string, name: string, run: () => Promise<void>) {
  it(`${id} ${name}`, async () => {
    await mkdir(directory, { recursive: true });
    try { await run(); results.push({ id, passed: true }); }
    catch (error) { results.push({ id, passed: false, error: String(error) }); throw error; }
  }, 240_000);
}

describe('React SSR + MySQL 浏览器完整链路', () => {
  scenario('FULL-001', '真实产物、无 JS SSR、安全 hydration、CRUD 失败恢复及进程重启持久化', async () => {
    const launched = await readyBrowser();
    let server = await startServer('FULL-001');
    const context = await launched.newContext({ viewport: { width: 1280, height: 850 } });
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    const errors: string[] = [];
    context.on('page', (page) => {
      page.on('pageerror', (error) => errors.push(String(error)));
      page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    });
    const special = '中文 </script><script>window.__injected=true</script> & "引号"';
    try {
      const created = await request(server.url, '/api/todos', 'POST', { title: special });
      expect(created.data.code).toBe(0);
      const seedId = created.data.data.id;
      const home = await request(server.url, '/');
      expect(home.response.status).toBe(200);
      expect(home.response.headers.get('content-type')).toContain('text/html');
      expect(home.text).toContain('&lt;/script&gt;');
      expect(home.text).not.toContain('<script>window.__injected');
      await writeFile(path.join(directory, 'FULL-001.ssr.html'), home.text);
      const assets = [...home.text.matchAll(/(?:src|href)="(\/assets\/[^" ]+)"/g)].map((match) => match[1]);
      expect(assets.some((asset) => asset.endsWith('.js'))).toBe(true);
      expect(assets.some((asset) => asset.endsWith('.css'))).toBe(true);
      for (const asset of assets) {
        const resource = await request(server.url, asset);
        expect(resource.response.status).toBe(200);
        expect(resource.text.length).toBeGreaterThan(100);
      }
      for (const route of ['/docs', '/openapi.json', '/entry-server.mjs', '/web/server/entry-server.mjs',
        '/assets/%2e%2e%2findex.html', '/assets/%2e%2e%2f.vite/manifest.json']) {
        expect((await request(server.url, route)).data.code).toBe(404);
      }
      const staticContext = await launched.newContext({ javaScriptEnabled: false });
      try {
        const page = await staticContext.newPage();
        await page.goto(server.url);
        await waitForText(page, special);
        await page.screenshot({ path: path.join(directory, 'FULL-001.no-js.png'), fullPage: true });
      } finally { await staticContext.close(); }

      const page = await context.newPage();
      await page.goto(server.url);
      await waitForText(page, special);
      expect(await page.evaluate(() => (window as unknown as { __injected?: boolean }).__injected)).toBeUndefined();
      const titleInput = page.getByRole('textbox', { name: '新待办标题' });
      await titleInput.fill('  浏览器新增与持久化  ');
      await page.getByRole('button', { name: '添加待办', exact: true }).click();
      await waitForText(page, '浏览器新增与持久化');
      const row = page.getByRole('listitem').filter({ hasText: '浏览器新增与持久化' });
      await row.getByRole('button', { name: '编辑' }).click();
      await page.getByRole('textbox', { name: '编辑待办标题' }).fill('取消后的值不应保存');
      await page.getByRole('button', { name: '取消编辑' }).click();
      await waitForText(page, '浏览器新增与持久化');
      await row.getByRole('button', { name: '编辑' }).click();
      await page.getByRole('textbox', { name: '编辑待办标题' }).fill('中文编辑后 "保留" & 完成');
      await page.getByRole('button', { name: '保存修改' }).click();
      await waitForText(page, '中文编辑后 "保留" & 完成');
      const edited = page.getByRole('listitem').filter({ hasText: '中文编辑后 "保留" & 完成' });
      await edited.getByRole('checkbox').click();
      await page.waitForFunction(() => document.querySelectorAll('input[type="checkbox"]:checked').length === 1);
      await page.reload();
      expect(await page.getByRole('listitem').filter({ hasText: '中文编辑后 "保留" & 完成' }).getByRole('checkbox').isChecked()).toBe(true);

      // 真实并发删除：编辑前被另一 HTTP 客户端删除，失败后仍保留用户输入且可取消恢复。
      const specialRow = page.getByRole('listitem').filter({ hasText: special });
      await specialRow.getByRole('button', { name: '编辑' }).click();
      const missingTitle = '记录已被删除但用户输入仍保留';
      await page.getByRole('textbox', { name: '编辑待办标题' }).fill(missingTitle);
      expect((await request(server.url, `/api/todos/${seedId}`, 'DELETE')).data.code).toBe(0);
      await page.getByRole('button', { name: '保存修改' }).click();
      await page.getByRole('alert').waitFor();
      expect(await page.getByRole('textbox', { name: '编辑待办标题' }).inputValue()).toBe(missingTitle);
      await page.getByRole('button', { name: '取消编辑' }).click();
      await page.reload();
      const before = (await request(server.url, '/api/todos')).data.data;
      for (const invalid of [{ title: '   ' }, { title: '长'.repeat(201) }]) {
        expect((await request(server.url, '/api/todos', 'POST', invalid)).data.code).toBe(400);
      }
      expect((await request(server.url, '/api/todos/invalid', 'PATCH', { completed: true })).data.code).toBe(400);
      expect((await request(server.url, `/api/todos/${seedId}`, 'PATCH', { title: '丢失' })).data.code).toBe(404);
      expect((await request(server.url, '/api/todos')).data.data).toEqual(before);

      await titleInput.fill('可删除的第二条');
      await page.getByRole('button', { name: '添加待办', exact: true }).click();
      await waitForText(page, '可删除的第二条');
      page.once('dialog', (dialog) => dialog.dismiss());
      await page.getByRole('listitem').filter({ hasText: '可删除的第二条' }).getByRole('button', { name: '删除', exact: true }).click();
      await waitForText(page, '可删除的第二条');
      page.once('dialog', (dialog) => dialog.accept());
      await page.getByRole('listitem').filter({ hasText: '可删除的第二条' }).getByRole('button', { name: '删除', exact: true }).click();
      await page.getByText('可删除的第二条', { exact: true }).waitFor({ state: 'detached' });
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: path.join(directory, 'FULL-001.mobile.png'), fullPage: true });
      await server.close();
      server = await startServer('FULL-001-restart');
      await page.goto(server.url);
      await waitForText(page, '中文编辑后 "保留" & 完成');
      expect(await page.getByRole('checkbox').isChecked()).toBe(true);
      const final = (await request(server.url, '/api/todos')).data.data;
      expect(final).toHaveLength(1);
      expect(final[0]).toMatchObject({ title: '中文编辑后 "保留" & 完成', completed: true });
      await writeFile(path.join(directory, 'FULL-001.database.json'), normalize(JSON.stringify(final, null, 2)) + '\n');
      expect(errors).toEqual([]);
      await page.setViewportSize({ width: 1280, height: 850 });
      await page.screenshot({ path: path.join(directory, 'FULL-001.desktop.png'), fullPage: true });
    } finally {
      await cleanup(
        () => context.tracing.stop({ path: path.join(directory, 'FULL-001.trace.zip') }),
        () => context.close(),
        () => server.close()
      );
    }
  });

  scenario('FULL-002', '开发模式同端口 HMR 更新与下一次 SSR 内容一致且保留客户端状态', async () => {
    const launched = await readyBrowser();
    const workingDirectory = await mkdtemp(path.join(project, '.web-e2e-'));
    temporaryDirectories.push(workingDirectory);
    const webRoot = path.join(workingDirectory, 'web');
    await cp(path.join(project, 'src/web'), webRoot, { recursive: true });
    await cp(path.join(project, 'src/shared'), path.join(workingDirectory, 'shared'), { recursive: true });
    const server = await startServer('FULL-002', webRoot);
    const context = await launched.newContext();
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    try {
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(String(error)));
      await page.goto(server.url);
      await page.getByRole('heading', { name: '共享待办', exact: true }).waitFor();
      const input = page.getByRole('textbox', { name: '新待办标题' });
      await input.fill('热更新期间保留的草稿');
      const appFile = path.join(webRoot, 'App.tsx');
      const source = await readFile(appFile, 'utf8');
      expect(source).toContain('共享待办');
      await writeFile(appFile, source.replace('共享待办', '共享待办 · 热更新验收'));
      await page.getByRole('heading', { name: '共享待办 · 热更新验收', exact: true }).waitFor();
      expect(await input.inputValue()).toBe('热更新期间保留的草稿');
      const html = await request(server.url, '/');
      expect(html.text).toContain('共享待办 · 热更新验收');
      await writeFile(path.join(directory, 'FULL-002.ssr.html'), html.text);
      await page.reload();
      await page.getByRole('heading', { name: '共享待办 · 热更新验收', exact: true }).waitFor();
      const resource = await request(server.url, '/entry-client.tsx');
      expect(resource.response.status).toBe(200);
      expect(resource.text).toContain('hydrateRoot');
      expect((await request(server.url, '/health')).data.code).toBe(0);
      expect(pageErrors).toEqual([]);
      await page.screenshot({ path: path.join(directory, 'FULL-002.hmr.png'), fullPage: true });
      // 不完整请求模拟浏览器断流：SIGTERM 仍须在宽限期内关闭 HTTP、Vite 与连接池。
      const socket = connect(Number(new URL(server.url).port), '127.0.0.1');
      socket.on('error', () => undefined);
      try {
        await once(socket, 'connect');
        socket.write('POST /api/todos HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"title":"');
        const disconnected = once(socket, 'close');
        await server.close();
        await disconnected;
        exchanges.push({ scenario: 'FULL-002', unfinishedRequest: true, gracefulExit: true });
      } finally { socket.destroy(); }
    } finally {
      await cleanup(
        () => context.tracing.stop({ path: path.join(directory, 'FULL-002.trace.zip') }),
        () => context.close(),
        () => server.close(),
        () => rm(workingDirectory, { recursive: true, force: true })
      );
    }
  });
});

afterAll(async () => {
  await cleanup(
    async () => { await browser?.close(); },
    async () => { await database?.close(); },
    ...temporaryDirectories.map((temporary) => () => rm(temporary, { recursive: true, force: true }))
  );
  await mkdir(directory, { recursive: true });
  const contract = {
    command: 'pnpm build', targeted: '先编译后运行 pnpm exec vitest run tests/fullstack.e2e.test.ts',
    complete: results.length === 2, results, exchanges, logs,
    runtime: 'real MySQL 8.4 / pure Node production / real Chromium / isolated dev source copy',
  };
  const filename = path.join(directory, 'fullstack-contract.json');
  await writeFile(filename, normalize(JSON.stringify(contract, null, 2)) + '\n');
  await writeFile(path.join(directory, 'README.md'), '# 全栈 E2E 工件\n\n准备 Docker 与 `pnpm exec playwright install chromium`，执行 `pnpm build` 完整重现。\n\n`fullstack-contract.json` 需 complete=true 且全部 passed=true。HTML 验证初始 SSR/安全转义；截图记录无 JS、移动端和 HMR；trace.zip 可用 `pnpm exec playwright show-trace artifacts/e2e/fullstack/FULL-001.trace.zip` 回放；database.json 为重启后数据库查询结果。\n\n定向执行前先编译后端与 Vite 两个产物，再运行 `pnpm exec vitest run tests/fullstack.e2e.test.ts`。定向报告不能替代全套最终验收。\n');
  expect(JSON.parse(await readFile(filename, 'utf8')).results).toHaveLength(results.length);
}, 60_000);
