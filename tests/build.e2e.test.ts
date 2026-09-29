import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createTestDatabase } from './helpers/database';

const project = path.resolve('.');
const directory = path.join(project, 'artifacts/e2e/build');
const compiledEntry = path.join(project, 'dist/app/index.js');
const rerun =
  'pnpm compile && pnpm exec vitest run tests/build.e2e.test.ts';
const results: { id: string; name: string; passed: boolean; error?: string }[] = [];
const exchanges: unknown[] = [];
const processes: {
  id: string;
  environment: string;
  stdout: string;
  stderr: string;
  cleanupErrors?: string[];
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
}[] = [];
const temporaryDirectories: string[] = [];

/** 只替换不稳定值；保留实际业务输入、堆栈行号和响应状态以便复核。 */
function normalize(text: string) {
  for (const temporaryDirectory of temporaryDirectories) {
    text = text.replaceAll(temporaryDirectory, '<temporary-directory>');
  }
  return text
    .replaceAll(project, '<project>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<timestamp>')
    .replace(/\b\d+(?:\.\d+)?ms\b/g, '<duration>ms')
    .replace(/BUILD_E2E_PORT:\d+/g, 'BUILD_E2E_PORT:<port>')
    .replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:<port>')
    .replace(/\(node:\d+\)/g, '(node:<pid>)');
}

/** 超时只限制当前操作，调用方仍须在 finally 关闭进程和监听。 */
async function within<T>(promise: Promise<T>, description: string, timeout = 15_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timeout: ${description}`)), timeout);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 验收直接加载本次构建产物；缺少 dist 是失败，不能跳过或递归触发 build。 */
async function withCompiledServer(
  id: string,
  environment: string,
  run: (url: string) => Promise<void>,
  databaseEnvironment: Record<string, string> = {}
) {
  try {
    await access(compiledEntry);
  } catch {
    throw new Error(
      '缺少 dist/app/index.js；请先运行 pnpm compile，再执行定向 E2E。'
    );
  }
  const workingDirectory = await mkdtemp(path.join(tmpdir(), 'koa-build-e2e-'));
  temporaryDirectories.push(workingDirectory);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    JWT_SECRET: 'e2e-only-not-a-production-secret',
    JWT_EXPIRES_IN: '2h',
    PORT: '3000',
    ENV: environment,
    FORCE_COLOR: '0',
    ...databaseEnvironment,
  };
  // 不继承测试 setup 的文档开关及 Node 预加载配置，真实核验默认配置和别名编译。
  for (const key of ['API_DOCS_ENABLED', 'NODE_OPTIONS', 'NODE_PATH', 'NO_COLOR']) delete env[key];
  const record: (typeof processes)[number] = { id, environment, stdout: '', stderr: '' };
  processes.push(record);
  const child = spawn(
    process.execPath,
    [path.join(project, 'tests/fixtures/compiledServer.cjs'), compiledEntry],
    { cwd: workingDirectory, env, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  child.stdout.on('data', (data) => {
    record.stdout += data.toString();
  });
  child.stderr.on('data', (data) => {
    record.stderr += data.toString();
  });
  const closed = new Promise<void>((resolve) => {
    child.once('close', (code, signal) => {
      record.exitCode = code;
      record.signal = signal;
      resolve();
    });
  });
  const ready = new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.stdout.on('data', () => {
      const match = record.stdout.match(/BUILD_E2E_PORT:(\d+)/);
      if (match) resolve(Number(match[1]));
    });
    void closed.then(() => reject(new Error(`构建产物提前退出：${record.stderr}`)));
  });
  const cleanupErrors: unknown[] = [];
  try {
    const port = await within(ready, `${id} compiled HTTP startup`);
    await run(`http://127.0.0.1:${port}`);
  } finally {
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      try {
        await within(closed, `${id} graceful close`, 3_000);
      } catch {
        cleanupErrors.push(new Error(`${id} 子进程未按期释放 HTTP 监听，已尝试强制关闭`));
        child.kill('SIGKILL');
        await within(closed, `${id} forced close`, 3_000);
      }
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await rmdir(workingDirectory);
    } catch (error) {
      cleanupErrors.push(error);
    }
    // 清理失败写入工件；验收本身失败时保留其原始异常，避免 finally 覆盖根因。
    if (cleanupErrors.length) record.cleanupErrors = cleanupErrors.map(String);
  }
  if (cleanupErrors.length) throw new AggregateError(cleanupErrors, `${id} 清理子进程失败`);
  expect(record.exitCode).toBe(0);
  expect(record.signal).toBeNull();
  return record;
}

/** 只有访问真实数据首页的场景启动 MySQL，普通 API/文档产物验收不依赖 Docker。 */
async function withCompiledDatabaseServer(
  id: string,
  environment: string,
  run: (url: string) => Promise<void>
) {
  const database = await createTestDatabase(id);
  try {
    return await withCompiledServer(id, environment, run, database.env);
  } finally {
    await database.close();
  }
}

/** 记录 HTTP 实际交换；大型本地资源保存长度与摘要，不把数 MB JS 写入报告。 */
async function exchange(id: string, url: string, route: string, input?: unknown, asset = false) {
  const method = input === undefined ? 'GET' : 'POST';
  const response = await fetch(`${url}${route}`, {
    method,
    ...(input === undefined
      ? {}
      : {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  const contentType = response.headers.get('content-type') ?? '';
  const body = contentType.includes('application/json') ? JSON.parse(text) : undefined;
  exchanges.push({
    id,
    method,
    route,
    input,
    status: response.status,
    contentType,
    ...(asset
      ? { bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') }
      : { response: body ?? text }),
  });
  return { status: response.status, contentType, body, text };
}

function scenario(id: string, name: string, run: () => Promise<void>) {
  it(`${id} ${name}`, async () => {
    try {
      await run();
      results.push({ id, name, passed: true });
    } catch (error) {
      results.push({ id, name, passed: false, error: String(error) });
      throw error;
    }
  }, 180_000);
}

describe('已编译 Node 服务端到端验收', () => {
  scenario(
    'BUILD-001',
    '开发构建通过纯 Node 完成文档、资源、转换、默认值和错误日志链路',
    async () => {
      const id = 'BUILD-001';
      const record = await withCompiledDatabaseServer(id, 'development', async (url) => {
        const specification = await exchange(id, url, '/openapi.json');
        expect(specification.status).toBe(200);
        expect(specification.body.openapi).toBe('3.1.0');
        expect(specification.body.code).toBeUndefined();
        expect(Object.keys(specification.body.paths).sort()).toEqual([
          '/',
          '/api/todos',
          '/api/todos/{id}',
          '/docs',
          '/health',
          '/openapi.json',
          '/validate',
        ]);
        const operation = specification.body.paths['/validate'].post;
        const requestSchema = operation.requestBody.content['application/json'].schema;
        expect(requestSchema.properties.ids.type).toBe('string');
        expect(requestSchema.properties.age.type).toBeUndefined();
        expect(requestSchema.properties.age.default).toBe(1);
        expect(operation.responses['400']).toBeUndefined();
        const variants = operation.responses['200'].content['application/json'].schema.anyOf;
        const successSchema = variants.find((entry: any) => entry.properties.code.const === 0);
        expect(successSchema.properties.data.properties.body.properties.ids).toMatchObject({
          type: 'array',
          items: { type: 'number' },
        });
        expect(variants.some((entry: any) => entry.properties.code.const === 400)).toBe(true);
        const html = await exchange(id, url, '/docs');
        expect(html.status).toBe(200);
        expect(html.contentType).toContain('text/html');
        expect(html.text).toContain('SwaggerUIBundle');
        expect(html.text).toContain('/openapi.json');
        expect(html.text).not.toMatch(/(?:src|href)="https?:/);
        const assets = [...html.text.matchAll(/(?:src|href)="(\/docs\/[^"]+)"/g)].map(
          (match) => match[1]
        );
        expect(assets).toContain('/docs/swagger-ui.css');
        expect(assets).toContain('/docs/swagger-ui-bundle.js');
        for (const asset of assets) {
          const resource = await exchange(id, url, asset, undefined, true);
          expect(resource.status).toBe(200);
          expect(resource.text.length).toBeGreaterThan(100);
          expect(resource.contentType).toMatch(asset.endsWith('.css') ? /text\/css/ : /javascript/);
        }

        const input = { username: 'alice', age: '2', ids: '1,,3,-4,2.5', extra: { kept: true } };
        const transformed = await exchange(id, url, '/validate', input);
        expect(transformed.status).toBe(200);
        expect(transformed.body).toEqual({
          code: 0,
          msg: 'success',
          data: { rawBody: input, body: { username: 'alice', age: 2, ids: [1, 0, 3, -4, 2.5] } },
        });
        const defaultsInput = { username: 'alice', ids: '', extra: ['retained'] };
        const defaults = await exchange(id, url, '/validate', defaultsInput);
        expect(defaults.status).toBe(200);
        expect(defaults.body).toEqual({
          code: 0,
          msg: 'success',
          data: { rawBody: defaultsInput, body: { username: 'alice', age: 1, ids: [0] } },
        });
        for (const input of [
          { username: 'alice', age: 'invalid', ids: '1' },
          { username: 'alice', ids: '1,invalid' },
          { username: 'ab', age: 2, ids: '1' },
        ]) {
          const rejected = await exchange(id, url, '/validate', input);
          expect(rejected.status).toBe(200);
          expect(rejected.body).toMatchObject({ code: 400, data: null });
          expect(rejected.body.msg).toEqual(expect.any(String));
          expect(rejected.text).not.toMatch(/"stack"|ZodError|\bat .*\.js:\d+/);
        }
        const health = await exchange(id, url, '/health');
        expect(health.status).toBe(200);
        expect(health.body).toMatchObject({
          code: 0,
          data: { status: 'ok', timestamp: expect.any(String) },
        });
        expect(Number.isNaN(Date.parse(health.body.data.timestamp))).toBe(false);
        const created = await exchange(id, url, '/api/todos', {
          title: '编译产物 <SSR> & MySQL 中文',
        });
        expect(created.body).toMatchObject({
          code: 0,
          data: { title: '编译产物 <SSR> & MySQL 中文', completed: false },
        });
        const home = await exchange(id, url, '/');
        expect(home.status).toBe(200);
        expect(home.contentType).toContain('text/html');
        expect(home.text).toContain('编译产物 &lt;SSR&gt; &amp; MySQL 中文');
        expect(home.text).not.toMatch(/(?:src|href)="https?:/);
        const pageAssets = [...home.text.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)].map(
          (match) => match[1]
        );
        expect(pageAssets.some((asset) => asset.endsWith('.js'))).toBe(true);
        expect(pageAssets.some((asset) => asset.endsWith('.css'))).toBe(true);
        for (const asset of pageAssets) {
          const resource = await exchange(id, url, asset, undefined, true);
          expect(resource.status).toBe(200);
          expect(resource.text.length).toBeGreaterThan(100);
          expect(resource.contentType).toMatch(asset.endsWith('.css') ? /text\/css/ : /javascript/);
        }
      });
      expect(record.stdout).toContain('[INFO]');
      expect(record.stdout).toContain('parseBody');
      expect(record.stdout).toContain('rawBody');
      expect(record.stdout).toContain('POST /validate 200');
      expect(record.stderr.match(/\[WARN\]/g)).toHaveLength(3);
      expect(record.stderr).toContain('/validate');
      expect(record.stderr).toContain('AppError:');
      expect(record.stderr).toContain('/dist/middlewares/validate.js:');
      expect(record.stderr).not.toContain('[ERROR]');
      expect(record.stdout).not.toContain('[WARN]');
    }
  );

  scenario('BUILD-002', '生产构建默认隐藏文档并保持业务响应', async () => {
    const id = 'BUILD-002';
    const record = await withCompiledServer(id, 'production', async (url) => {
      for (const route of [
        '/docs',
        '/openapi.json',
        '/docs/swagger-ui.css',
        '/docs/swagger-ui-bundle.js',
      ]) {
        const missing = await exchange(id, url, route);
        expect(missing.status).toBe(200);
        expect(missing.contentType).toContain('application/json');
        expect(missing.body).toEqual({ code: 404, msg: 'Not Found', data: null });
      }
      const health = await exchange(id, url, '/health');
      expect(health.status).toBe(200);
      expect(health.body).toMatchObject({
        code: 0,
        data: { status: 'ok', timestamp: expect.any(String) },
      });
      const input = { username: 'alice', age: true, ids: '-1,,2.5', extra: 'retained' };
      const valid = await exchange(id, url, '/validate', input);
      expect(valid.status).toBe(200);
      expect(valid.body).toEqual({
        code: 0,
        msg: 'success',
        data: { rawBody: input, body: { username: 'alice', age: 1, ids: [-1, 0, 2.5] } },
      });
      const invalid = await exchange(id, url, '/validate', { username: 'alice', age: 0, ids: '1' });
      expect(invalid.status).toBe(200);
      expect(invalid.body).toMatchObject({ code: 400, data: null });
      expect(invalid.text).not.toMatch(/"stack"|ZodError|\bat .*\.js:\d+/);
    });
    expect(record.stdout).toContain('[INFO]');
    expect(record.stderr.match(/\[WARN\]/g)).toHaveLength(1);
    expect(record.stderr).not.toContain('[ERROR]');
  });
});

afterAll(async () => {
  await mkdir(directory, { recursive: true });
  const filename = path.join(directory, 'build-contract.json');
  const contract = {
    command: rerun,
    complete: results.length === 2,
    runtime: 'pure Node / dist/app/index.js / no ts-node or alias preload',
    configuration: { docsFlag: 'unset', localDotenv: 'isolated', port: 'ephemeral' },
    results,
    exchanges,
    processes,
  };
  await writeFile(filename, normalize(JSON.stringify(contract, null, 2)) + '\n');
  for (const record of processes) {
    await writeFile(path.join(directory, `${record.id}.stdout.log`), normalize(record.stdout));
    await writeFile(path.join(directory, `${record.id}.stderr.log`), normalize(record.stderr));
  }
  await writeFile(
    path.join(directory, 'README.md'),
    '# 编译产物 E2E 验收工件\n\n' +
      '先在项目根目录运行 `pnpm install --frozen-lockfile`；BUILD-001 需要可用的 Docker，由测试管理独占 MySQL 容器。\n\n' +
      `定向重跑：\`${rerun}\`。开发结束运行 \`pnpm build\` 执行完整构建验收。\n\n` +
      '- `build-contract.json`：实际请求响应、场景断言结果、子进程 stdout/stderr；完整通过要求 `complete: true` 且所有 `results[].passed: true`。\n' +
      '- `BUILD-*.stdout.log` / `BUILD-*.stderr.log`：与 JSON 同源的分流日志。时间戳、耗时、临时端口、进程 ID 和绝对路径已规范化。\n' +
      '- 大型 Swagger JS/CSS 只记录响应状态、类型、字节数与 SHA-256；完整 OpenAPI 定义保留在请求响应记录内。\n\n' +
      'BUILD-001 使用独占 MySQL 8.4 验证待办 SSR 和客户端资源，核验开发默认文档、复杂转换/默认值/非法输入及日志；BUILD-002 核验生产默认隐藏文档、业务兼容和警告日志。\n\n' +
      '子进程用纯 Node 加载已编译入口，清除预加载配置，在临时空目录启动并使用临时监听端口及固定测试 JWT_SECRET；不读取本地 .env，不访问正式服务。定向运行单个用例的 `complete` 为 false。\n'
  );
  const saved = JSON.parse(await readFile(filename, 'utf8'));
  expect(saved.results).toHaveLength(results.length);
  expect(saved.complete).toBe(results.length === 2);
  expect(saved.exchanges).toHaveLength(exchanges.length);
  for (const record of processes) {
    expect(await readFile(path.join(directory, `${record.id}.stdout.log`), 'utf8')).toBe(
      normalize(record.stdout)
    );
    expect(await readFile(path.join(directory, `${record.id}.stderr.log`), 'utf8')).toBe(
      normalize(record.stderr)
    );
  }
});
