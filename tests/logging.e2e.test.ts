import 'reflect-metadata';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import type { Context } from 'koa';
import request from 'supertest';
import { container, inject } from 'tsyringe';
import { afterAll, describe, expect, it } from 'vitest';
import z from 'zod';

import { createApp } from '../src/app/index';
import { AppError } from '../src/errors/AppError';
import { Controller, Route } from '../src/http/decorators';
import { Logger } from '../src/logging/Logger';

type Level = 'info' | 'warn' | 'error';
interface LogEntry {
  level: Level;
  message: string;
  details: unknown[];
}
interface ProcessRecord {
  name: string;
  environment: Record<string, string | undefined>;
  stdout: string;
  stderr: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
}

const directory = path.resolve('artifacts/e2e/logging');
const results: { name: string; passed: boolean; error?: string }[] = [];
const exchanges: unknown[] = [];
const injectedLogs: unknown[] = [];
const processes: ProcessRecord[] = [];
const scenarioCount = 5;
const ansi = /\u001b\[[0-9;]*m/g;

/** 替身只替换日志输出边界，应用、容器、路由和 HTTP 请求仍走真实链路。 */
class CaptureLogger extends Logger {
  readonly entries: LogEntry[] = [];

  override info(message: string, ...details: unknown[]) {
    this.entries.push({ level: 'info', message, details });
  }

  override warn(message: string, ...details: unknown[]) {
    this.entries.push({ level: 'warn', message, details });
  }

  override error(message: string, ...details: unknown[]) {
    this.entries.push({ level: 'error', message, details });
  }
}

const sharedError = new Error('E2E_SHARED_ERROR');
const responses = { 200: { description: 'E2E response', schema: z.unknown() } };

@Controller('/__logging')
class InjectedLoggingController {
  constructor(@inject(Logger) private readonly logger: Logger) {}

  @Route('get', '/normal', { summary: 'E2E injected logger', responses })
  async normal(ctx: Context) {
    await Promise.resolve();
    this.logger.log('E2E_CONTROLLER_INFO', { id: 'sku-42' });
    this.logger.warn('E2E_CONTROLLER_WARNING');
    ctx.ok({ id: 'sku-42' });
  }

  @Route('get', '/failure/:kind', { summary: 'E2E error families', responses })
  async failure(ctx: Context) {
    await Promise.resolve();
    switch (ctx.params.kind) {
      case 'hidden':
        throw new AppError(403, 'E2E_HIDDEN_ERROR', false);
      case 'server':
        throw new AppError(500, 'E2E_SERVER_ERROR');
      case 'business':
        throw new AppError(1001, 'E2E_BUSINESS_ERROR');
      case 'primitive':
        throw 'E2E_PRIMITIVE_ERROR';
      case 'http-hidden':
        ctx.throw(403, 'E2E_HTTP_PRIVATE', { expose: false });
        break;
      case 'http-server':
        ctx.throw(503, 'E2E_HTTP_DATABASE_PRIVATE');
        break;
      case 'http-public':
        ctx.throw(422, 'E2E_HTTP_PUBLIC');
        break;
      default:
        throw sharedError;
    }
  }
}

function normalize(value: string) {
  return value
    .replaceAll(path.resolve('.'), '<project>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<timestamp>')
    .replace(/\b\d+(?:\.\d+)?ms\b/g, '<duration>ms')
    .replace(/E2E_PORT:\d+/g, 'E2E_PORT:<port>')
    .replace(/(::|0\.0\.0\.0|127\.0\.0\.1):\d+/g, '$1:<port>')
    .replace(/\bport: \d+/g, 'port: <port>')
    .replace(/\(node:\d+\)/g, '(node:<pid>)');
}

function textOf(entry: LogEntry) {
  return `${entry.message} ${inspect(entry.details, { depth: 8, colors: false })}`;
}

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
    60_000
  );
}

async function within<T>(promise: Promise<T>, description: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timeout: ${description}`)), 15_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 独立空工作目录阻止 dotenv 读取开发者密钥；管道保留真实 ANSI 和 stdout/stderr。 */
async function startProcess(
  name: string,
  entry: string,
  environment: Record<string, string | undefined>
) {
  const workingDirectory = await mkdtemp(path.join(tmpdir(), 'koa-logging-e2e-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    JWT_SECRET: 'e2e-only-not-a-production-secret',
    JWT_EXPIRES_IN: '2h',
    ENV: 'test',
    API_DOCS_ENABLED: 'false',
    FORCE_COLOR: undefined,
    NO_COLOR: undefined,
    ...environment,
  };
  for (const key of Object.keys(env)) {
    if (env[key] === undefined) delete env[key];
  }
  const source = `process.chdir(${JSON.stringify(workingDirectory)});require(${JSON.stringify(path.resolve(entry))});`;
  const child: ChildProcess = spawn(
    process.execPath,
    ['-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register', '-e', source],
    { env, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const record: ProcessRecord = { name, environment, stdout: '', stderr: '' };
  processes.push(record);
  child.stdout!.on('data', (data) => {
    record.stdout += data.toString();
  });
  child.stderr!.on('data', (data) => {
    record.stderr += data.toString();
  });
  const closed = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      record.exitCode = code;
      record.signal = signal;
      resolve();
    });
  });
  return {
    child,
    record,
    closed,
    async cleanup() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      try {
        await within(closed, `${name} process close`);
      } finally {
        await rmdir(workingDirectory);
      }
    },
  };
}

async function withHttpProcess(name: string, environment: Record<string, string | undefined>) {
  const running = await startProcess(name, 'tests/fixtures/loggingServer.ts', environment);
  try {
    const port = await within(
      new Promise<number>((resolve, reject) => {
        const parsePort = () => {
          const match = running.record.stdout.match(/E2E_PORT:(\d+)/);
          if (match) resolve(Number(match[1]));
        };
        running.child.stdout!.on('data', parsePort);
        parsePort();
        running.closed.then(
          () => reject(new Error(`Premature exit: ${running.record.stderr}`)),
          reject
        );
      }),
      `${name} HTTP startup`
    );
    for (const route of ['/__logging/normal', '/__logging/error']) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, {
        signal: AbortSignal.timeout(10_000),
      });
      const body = await response.json();
      exchanges.push({ fixture: name, route, status: response.status, body });
      expect(response.status).toBe(200);
      expect(body).toEqual(
        route.endsWith('/normal')
          ? { code: 0, msg: 'success', data: { id: 'sku-42' } }
          : { code: 500, msg: 'Internal Server Error', data: null }
      );
    }
  } finally {
    await running.cleanup();
  }
  return running.record;
}

describe('依赖注入与分级日志 E2E', () => {
  scenario(
    'LOG-001 日志实例按应用隔离、链路共享且异常按级别只记录一次',
    async () => {
      const scopes = [container.createChildContainer(), container.createChildContainer()];
      const loggers = [new CaptureLogger(), new CaptureLogger()];
      const clients = scopes.map((scope, index) => {
        scope.registerInstance(Logger, loggers[index]);
        return request(
          createApp({
            docsEnabled: false,
            container: scope,
            additionalControllers: [InjectedLoggingController],
          }).callback()
        );
      });
      try {
        for (let index = 0; index < clients.length; index++) {
          const client = clients[index];
          const logger = loggers[index];
          const otherCount = loggers[1 - index].entries.length;
          const normal = await client.get('/__logging/normal');
          expect(normal.status).toBe(200);
          expect(normal.body).toEqual({ code: 0, msg: 'success', data: { id: 'sku-42' } });
          expect(
            logger.entries.filter((entry) => entry.message === 'E2E_CONTROLLER_INFO')
          ).toHaveLength(1);
          expect(
            logger.entries.find((entry) => entry.message === 'E2E_CONTROLLER_INFO')?.level
          ).toBe('info');
          expect(
            logger.entries.find((entry) => entry.message === 'E2E_CONTROLLER_WARNING')?.level
          ).toBe('warn');
          expect(
            logger.entries.some(
              (entry) =>
                entry.level === 'info' && entry.message.includes('GET /__logging/normal 200')
            )
          ).toBe(true);

          for (const [kind, marker, code, message, level] of [
            ['unknown', 'E2E_SHARED_ERROR', 500, 'Internal Server Error', 'error'],
            ['unknown', 'E2E_SHARED_ERROR', 500, 'Internal Server Error', 'error'],
            ['hidden', 'E2E_HIDDEN_ERROR', 403, 'error', 'warn'],
            ['server', 'E2E_SERVER_ERROR', 500, 'E2E_SERVER_ERROR', 'error'],
            ['business', 'E2E_BUSINESS_ERROR', 1001, 'E2E_BUSINESS_ERROR', 'warn'],
            ['primitive', 'E2E_PRIMITIVE_ERROR', 500, 'Internal Server Error', 'error'],
            ['http-hidden', 'E2E_HTTP_PRIVATE', 403, 'error', 'warn'],
            ['http-server', 'E2E_HTTP_DATABASE_PRIVATE', 503, 'error', 'error'],
            ['http-public', 'E2E_HTTP_PUBLIC', 422, 'E2E_HTTP_PUBLIC', 'warn'],
          ] as const) {
            const before = logger.entries.length;
            const response = await client.get(`/__logging/failure/${kind}`);
            expect(response.status).toBe(200);
            expect(response.body).toEqual({ code, msg: message, data: null });
            const current = logger.entries.slice(before);
            const diagnostics = current.filter((entry) => entry.level !== 'info');
            expect(diagnostics).toHaveLength(1);
            expect(diagnostics[0].level).toBe(level);
            expect(textOf(diagnostics[0])).toContain(marker);
            expect(textOf(diagnostics[0])).toContain(`/__logging/failure/${kind}`);
            expect(current.filter((entry) => entry.level === 'info')).toHaveLength(1);
            exchanges.push({
              fixture: `injected-${index}`,
              kind,
              status: response.status,
              body: response.body,
            });
          }

          const transformed = await client
            .post('/validate')
            .send({ username: 'alice', age: '2', ids: '1,,3', extra: 'kept' });
          expect(transformed.body.data.body).toEqual({ username: 'alice', age: 2, ids: [1, 0, 3] });
          expect(transformed.body.data.rawBody.extra).toBe('kept');
          for (const message of ['parseBody', 'rawBody']) {
            expect(logger.entries.find((entry) => entry.message === message)?.level).toBe('info');
          }
          const beforeInvalid = logger.entries.length;
          const invalid = await client.post('/validate').send({ username: 'ab', ids: '1' });
          expect(invalid.status).toBe(200);
          expect(invalid.body).toMatchObject({ code: 400, data: null });
          expect(
            logger.entries
              .slice(beforeInvalid)
              .filter((entry) => entry.level !== 'info')
              .map((entry) => entry.level)
          ).toEqual(['warn']);

          const beforeMalformed = logger.entries.length;
          const malformed = await client
            .post('/validate')
            .set('Content-Type', 'application/json')
            .send('{broken-json');
          expect(malformed.status).toBe(400);
          expect(malformed.type).toBe('text/plain');
          expect(malformed.text.length).toBeGreaterThan(0);
          expect(logger.entries.slice(beforeMalformed).map((entry) => entry.level)).toEqual([
            'warn',
          ]);
          expect(textOf(logger.entries[beforeMalformed])).toContain('/validate');
          const missing = await client.get('/missing-logging-e2e');
          expect(missing.status).toBe(200);
          expect(missing.body).toEqual({ code: 404, msg: 'Not Found', data: null });
          expect((await client.put('/health')).status).toBe(405);
          expect(loggers[1 - index].entries).toHaveLength(otherCount);
          exchanges.push({
            fixture: `injected-${index}`,
            malformed: { status: malformed.status, type: malformed.type },
            invalid: invalid.body,
            transformed: transformed.body,
          });
          injectedLogs.push({
            fixture: `injected-${index}`,
            entries: logger.entries.map((entry) => ({
              level: entry.level,
              output: normalize(textOf(entry)),
            })),
          });
        }
      } finally {
        await Promise.all(scopes.map((scope) => scope.dispose()));
      }
    }
  );

  scenario(
    'LOG-002 真实输出流按等级显示颜色并保留循环对象和错误堆栈',
    async () => {
      const record = await withHttpProcess('forced-color', { FORCE_COLOR: '1' });
      expect(record.stdout).toContain('\u001b[32m[INFO]\u001b[0m');
      expect(record.stderr).toContain('\u001b[33m[WARN]\u001b[0m');
      expect(record.stderr).toContain('\u001b[31m[ERROR]\u001b[0m');
      expect(record.stdout).toContain('E2E_NORMAL');
      expect(record.stdout).toContain('[Circular *1]');
      expect(record.stdout).not.toContain('E2E_WARNING');
      expect(record.stdout).not.toContain('E2E_UNKNOWN_ERROR');
      expect(record.stderr).not.toContain('E2E_NORMAL');
      expect(record.stderr).toContain('E2E_WARNING');
      expect(record.stderr.match(/\[ERROR\]/g)).toHaveLength(1);
      expect(record.stderr).toContain('Error: E2E_UNKNOWN_ERROR');
      expect(record.stderr).toContain('at LoggingServerController.error');
      expect(record.stdout.replace(ansi, '')).toMatch(
        /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z.*\[INFO\].*E2E_NORMAL/
      );
    }
  );

  scenario('LOG-003 管道、关闭颜色及 NO_COLOR 优先级正确', async () => {
    for (const [name, environment] of [
      ['non-tty', {}],
      ['color-disabled', { FORCE_COLOR: '0' }],
      ['no-color-priority', { FORCE_COLOR: '1', NO_COLOR: '' }],
    ] as const) {
      const record = await withHttpProcess(name, environment);
      expect(record.stdout).not.toMatch(ansi);
      expect(record.stderr).not.toMatch(ansi);
      expect(record.stdout).toContain('[INFO]');
      expect(record.stderr).toContain('[WARN]');
      expect(record.stderr).toContain('[ERROR]');
      expect(record.stderr.match(/\[ERROR\]/g)).toHaveLength(1);
    }
  });

  scenario(
    'LOG-004 配置错误自动记录一次 ERROR 并以退出码 1 结束',
    async () => {
      const running = await startProcess('invalid-configuration', 'src/app.ts', {
        JWT_SECRET: '',
        PORT: '3000',
        FORCE_COLOR: '0',
      });
      try {
        await within(running.closed, 'invalid configuration exit');
        expect(running.record.exitCode).toBe(1);
        expect(running.record.stderr.match(/\[ERROR\]/g)).toHaveLength(1);
        expect(running.record.stderr).toContain('Invalid environment variables');
        expect(running.record.stderr).toContain('JWT_SECRET');
        expect(running.record.stdout).not.toContain('Server is running');
      } finally {
        await running.cleanup();
      }
    }
  );

  scenario('LOG-005 端口占用自动记录一次 ERROR 并以退出码 1 结束', async () => {
    const occupied = createServer();
    await new Promise<void>((resolve, reject) => {
      occupied.once('error', reject);
      // 与真实入口使用相同的默认绑定地址，避免 macOS 将 IPv4 与 IPv6 视为可共存监听。
      occupied.listen(0, resolve);
    });
    try {
      const address = occupied.address();
      if (!address || typeof address === 'string') throw new Error('Missing occupied server port');
      const running = await startProcess('listen-failure', 'src/app.ts', {
        PORT: String(address.port),
        FORCE_COLOR: '0',
      });
      try {
        await within(running.closed, 'listen failure exit');
        expect(running.record.exitCode).toBe(1);
        expect(running.record.stderr.match(/\[ERROR\]/g)).toHaveLength(1);
        expect(running.record.stderr).toContain('EADDRINUSE');
        expect(running.record.stdout).not.toContain('Server is running');
      } finally {
        await running.cleanup();
      }
    } finally {
      await new Promise<void>((resolve, reject) =>
        occupied.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });
});

afterAll(async () => {
  await mkdir(directory, { recursive: true });
  const contract = {
    command: 'pnpm exec vitest run tests/logging.e2e.test.ts',
    complete: results.length === scenarioCount,
    results,
    exchanges,
    injectedLogs,
    processes: processes.map((record) => ({
      ...record,
      environment: Object.fromEntries(
        Object.entries(record.environment).map(([key, value]) => [
          key,
          key === 'PORT' ? '<port>' : value,
        ])
      ),
      stdout: normalize(record.stdout),
      stderr: normalize(record.stderr),
    })),
  };
  await writeFile(
    path.join(directory, 'logging-contract.json'),
    JSON.stringify(contract, null, 2) + '\n'
  );
  for (const record of processes) {
    await writeFile(path.join(directory, `${record.name}.stdout.log`), record.stdout);
    await writeFile(path.join(directory, `${record.name}.stderr.log`), record.stderr);
  }
  await writeFile(
    path.join(directory, 'normalized.log'),
    processes
      .map(
        (record) =>
          `=== ${record.name} stdout ===\n${normalize(record.stdout.replace(ansi, ''))}\n=== ${record.name} stderr ===\n${normalize(record.stderr.replace(ansi, ''))}`
      )
      .join('\n')
  );
  await writeFile(
    path.join(directory, 'README.md'),
    '# 日志 E2E 验收工件\n\n在项目根目录运行 `pnpm install --frozen-lockfile`，然后运行 `pnpm exec vitest run tests/logging.e2e.test.ts` 重建本目录。开发结束运行 `pnpm test` 完成全部 E2E。\n\n- `logging-contract.json`：实际 HTTP 响应、注入日志、子进程输出和断言结果。完整验收要求 `complete: true` 且每项 `passed: true`。定向场景允许 `complete: false`。\n- `*.stdout.log` / `*.stderr.log`：原始输出，保留 ANSI 字节；可用 `cat` 查看颜色或用 `JSON.stringify` 查看转义码。\n- `normalized.log`：去除 ANSI 并规范化时间、耗时、进程 ID、临时端口及项目绝对路径，便于重复核验。错误堆栈行号仍保留以定位代码。\n\n测试使用隔离临时工作目录、固定测试 JWT_SECRET 和临时端口；不会读取本地 .env，不会向正式服务发送请求。stdout 与 stderr 分别核验，不假设两者合并后的先后顺序。\n'
  );
  const saved = JSON.parse(await readFile(path.join(directory, 'logging-contract.json'), 'utf8'));
  expect(saved.results.length).toBeGreaterThan(0);
  expect(saved.complete).toBe(results.length === scenarioCount);
  for (const record of processes) {
    expect(await readFile(path.join(directory, `${record.name}.stdout.log`), 'utf8')).toBe(
      record.stdout
    );
    expect(await readFile(path.join(directory, `${record.name}.stderr.log`), 'utf8')).toBe(
      record.stderr
    );
  }
});
