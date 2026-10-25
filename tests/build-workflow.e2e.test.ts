import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * 构建验收可能失败的方式（先于实现列明）：
 * 1. 只完成 tsc，遗漏 alias 重写，导致编译后的 HTTP 服务无法被 Node 加载。
 * 2. 构建没有执行真实 HTTP 验收，或报告不包含具体用例，成功退出却没有当前证据。
 * 3. 编译失败仍运行旧 dist，或复用旧 report.json/report.md，产生假成功报告。
 * 4. HTTP 契约断言失败被构建吞掉，退出码仍为零，或失败用例无法从报告定位。
 * 5. 临时项目加载了仓库完整测试，造成递归构建；子进程或监听端口未被回收。
 * 6. React 类型检查、浏览器或 SSR 构建失败却进入 E2E，或清空后端 dist。
 * 7. skipped/todo/only 或空报告被当成完整通过；旧源码删除后 dist 仍可执行。
 * 8. 测试源码类型错误不阻断构建，或工件缺失/损坏仍得到完整验收标记。
 *
 * 下列测试将真实 runner 复制到独立项目，复用已安装工具而不替换命令。
 * 小项目执行 TypeScript → tsc-alias → Vitest → 真实 TCP HTTP 请求的完整链路。
 */
const projectRoot = path.resolve('.');
const artifactDirectory = path.join(projectRoot, 'artifacts/e2e/workflow');
const replay = 'pnpm exec vitest run tests/build-workflow.e2e.test.ts';
const results: { id: string; name: string; passed: boolean; error?: string }[] = [];
const processes: ProcessEvidence[] = [];

interface NativeReport {
  success: boolean;
  numPassedTests: number;
  numFailedTests: number;
  testResults: {
    assertionResults: {
      fullName: string;
      status: string;
      failureMessages: string[];
    }[];
  }[];
}

interface ProcessEvidence {
  id: string;
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  buildReport?: unknown;
  report?: unknown;
  markdown?: string | null;
  exchanges?: unknown;
}

/** 将临时路径、运行时刻、耗时和进程编号标准化，保留断言内容与退出原因。 */
function normalize(text: string, workingDirectory?: string) {
  let output = stripVTControlCharacters(text);
  if (workingDirectory) output = output.replaceAll(workingDirectory, '<fixture>');
  return output
    .replaceAll(projectRoot, '<project>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<timestamp>')
    .replace(/\b\d{2}:\d{2}:\d{2}\b/g, '<time>')
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s)\b/g, '<duration>')
    .replace(/\(node:\d+\)/g, '(node:<pid>)')
    .replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:<port>');
}

function scenario(id: string, name: string, run: () => Promise<void>) {
  it(`${id} ${name}`, async () => {
    try {
      await run();
      results.push({ id, name, passed: true });
    } catch (error) {
      results.push({ id, name, passed: false, error: normalize(String(error)) });
      throw error;
    }
  }, 60_000);
}

/** 仅 ENOENT 代表没有本次报告；权限、损坏等读取错误必须使验收失败。 */
async function optionalFile(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** 用真实 TypeScript 与别名依赖构造最小 HTTP 项目，测试目录不引用仓库测试。 */
async function createFixture(workingDirectory: string, failAssertion: boolean) {
  await Promise.all([
    mkdir(path.join(workingDirectory, 'scripts')),
    mkdir(path.join(workingDirectory, 'src')),
    mkdir(path.join(workingDirectory, 'web')),
    mkdir(path.join(workingDirectory, 'tests')),
    mkdir(path.join(workingDirectory, 'artifacts/e2e'), { recursive: true }),
    symlink(
      path.join(projectRoot, 'node_modules'),
      path.join(workingDirectory, 'node_modules'),
      'dir'
    ),
  ]);
  await Promise.all([
    copyFile(
      path.join(projectRoot, 'scripts/build.mjs'),
      path.join(workingDirectory, 'scripts/build.mjs')
    ),
    copyFile(path.join(projectRoot, 'scripts/evidence.mjs'), path.join(workingDirectory, 'scripts/evidence.mjs')),
    copyFile(path.join(projectRoot, 'scripts/package.mjs'), path.join(workingDirectory, 'scripts/package.mjs')),
    writeFile(path.join(workingDirectory, 'tests/acceptance.json'), JSON.stringify({
      ids: ['PROBE-001'], contracts: ['probe-contract.json'],
    })),
    writeFile(
      path.join(workingDirectory, 'package.json'),
      JSON.stringify({ private: true, type: 'commonjs' })
    ),
    writeFile(
      path.join(workingDirectory, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'CommonJS',
          moduleResolution: 'Node',
          rootDir: 'src',
          outDir: 'dist',
          baseUrl: '.',
          paths: { '@/*': ['src/*'] },
          strict: true,
          skipLibCheck: true,
          types: ['node'],
        },
        include: ['src/**/*.ts'],
      })
    ),
    writeFile(
      path.join(workingDirectory, 'tsconfig.web.json'),
      JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', jsx: 'react-jsx', strict: true, skipLibCheck: true, noEmit: true }, include: ['web/**/*'] })
    ),
    writeFile(path.join(workingDirectory, 'tsconfig.tests.json'), JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'Node16', moduleResolution: 'Node16', strict: true, skipLibCheck: true, noEmit: true },
      include: ['tests/**/*.ts'],
    })),
    writeFile(path.join(workingDirectory, 'tests/types.ts'), 'export const checked: number = 1;\n'),
    writeFile(path.join(workingDirectory, 'web/client.tsx'), "import { createRoot } from 'react-dom/client'; createRoot(document.getElementById('root')!).render(<p>构建验收</p>);\n"),
    writeFile(path.join(workingDirectory, 'web/server.tsx'), "import { renderToString } from 'react-dom/server'; export const render = () => renderToString(<p>构建验收</p>);\n"),
    writeFile(path.join(workingDirectory, 'vite.config.mts'), `
import { defineConfig } from 'vite';
export default defineConfig(({ isSsrBuild }) => ({
  build: { outDir: isSsrBuild ? 'dist/web/server' : 'dist/web/client',
    emptyOutDir: true, manifest: !isSsrBuild,
    rollupOptions: { input: isSsrBuild ? 'web/server.tsx' : 'web/client.tsx' } }
}));
`),
    writeFile(
      path.join(workingDirectory, 'vitest.config.mjs'),
      `
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node', include: ['tests/**/*.test.mjs'],
    maxWorkers: 1, fileParallelism: false,
    reporters: ['verbose', 'json'], outputFile: { json: 'artifacts/e2e/report.json' },
  },
});
`
    ),
    writeFile(
      path.join(workingDirectory, 'src/transform.ts'),
      `
export function transform(raw: { age: unknown; ids: string }) {
  const age = Number(raw.age);
  const ids = raw.ids.split(',').map(Number);
  if (!Number.isFinite(age) || ids.some((id) => !Number.isFinite(id))) {
    throw new Error('invalid numeric input');
  }
  return { age, ids };
}
`
    ),
    writeFile(
      path.join(workingDirectory, 'src/server.ts'),
      `
import { createServer } from 'node:http';
import { transform } from '@/transform';
export function createHttpServer() {
  return createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    let text = '';
    for await (const chunk of req) text += chunk.toString();
    try {
      const raw = JSON.parse(text);
      res.end(JSON.stringify({ code: 200, raw, body: transform(raw) }));
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ code: 400, message: 'invalid numeric input' }));
    }
  });
}
`
    ),
    writeFile(
      path.join(workingDirectory, 'tests/http.test.mjs'),
      `
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
const require = createRequire(import.meta.url);
// 让 Node 直接加载编译文件；没有 ts-node 或别名解析预加载。
const { createHttpServer } = require('../dist/server.js');
it('PROBE-001 编译后 HTTP 数字转换、原始字段和非法输入', async () => {
  const server = createHttpServer();
  const exchanges = [];
  let passed = false;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const url = 'http://127.0.0.1:' + server.address().port + '/validate';
    for (const input of [
      { age: '23', ids: '1,,3', extra: 'retained' },
      { age: 'invalid', ids: '1,2' },
    ]) {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input), signal: AbortSignal.timeout(5000),
      });
      exchanges.push({ request: input, status: response.status, response: await response.json() });
    }
    expect(exchanges[0]).toEqual({
      request: { age: '23', ids: '1,,3', extra: 'retained' }, status: 200,
      response: { code: 200, raw: { age: '23', ids: '1,,3', extra: 'retained' },
        body: { age: ${failAssertion ? '999' : '23'}, ids: [1, 0, 3] } },
    });
    expect(exchanges[1]).toMatchObject({ status: 400, response: { code: 400 } });
    passed = true;
  } finally {
    try {
      await writeFile('artifacts/e2e/probe-exchanges.json', JSON.stringify(exchanges, null, 2));
      await writeFile('artifacts/e2e/probe-contract.json', JSON.stringify({ complete: true, results: [{ id: 'PROBE-001', passed }] }));
    } finally {
      server.closeAllConnections();
      if (server.listening) {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    }
  }
});
`
    ),
  ]);
}

/** 限制整条子构建的运行时间，超时时终止进程组，防止遗留 Vitest worker。 */
async function runBuild(id: string, workingDirectory: string) {
  const evidence: ProcessEvidence = {
    id,
    command: 'node scripts/build.mjs',
    stdout: '',
    stderr: '',
    exitCode: null,
    signal: null,
    timedOut: false,
  };
  processes.push(evidence);
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
  for (const key of ['FORCE_COLOR', 'NODE_OPTIONS', 'VITEST', 'VITEST_POOL_ID', 'VITEST_WORKER_ID'])
    delete env[key];
  const child = spawn(process.execPath, ['scripts/build.mjs'], {
    cwd: workingDirectory,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  child.stdout.on('data', (data) => {
    evidence.stdout += data.toString();
  });
  child.stderr.on('data', (data) => {
    evidence.stderr += data.toString();
  });
  const timer = setTimeout(() => {
    evidence.timedOut = true;
    if (process.platform !== 'win32' && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    } else child.kill('SIGKILL');
  }, 45_000);
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => {
        evidence.exitCode = code;
        evidence.signal = signal;
        resolve();
      });
    });
  } finally {
    clearTimeout(timer);
    evidence.stdout = normalize(evidence.stdout, workingDirectory);
    evidence.stderr = normalize(evidence.stderr, workingDirectory);
  }
  expect(evidence.timedOut, evidence.stderr).toBe(false);
  const outputDirectory = path.join(workingDirectory, 'artifacts/e2e');
  const [buildText, reportText, markdown, exchangeText] = await Promise.all([
    optionalFile(path.join(outputDirectory, 'build-report.json')),
    optionalFile(path.join(outputDirectory, 'report.json')),
    optionalFile(path.join(outputDirectory, 'report.md')),
    optionalFile(path.join(outputDirectory, 'probe-exchanges.json')),
  ]);
  evidence.buildReport = buildText ? JSON.parse(buildText) : null;
  const report: NativeReport | null = reportText ? JSON.parse(reportText) : null;
  evidence.report = report
    ? {
        success: report.success,
        numPassedTests: report.numPassedTests,
        numFailedTests: report.numFailedTests,
        assertions: report.testResults
          .flatMap((suite) => suite.assertionResults)
          .map((assertion) => ({
            name: assertion.fullName,
            status: assertion.status,
            failureMessages: assertion.failureMessages.map((message) =>
              normalize(message, workingDirectory)
            ),
          })),
      }
    : null;
  evidence.markdown = markdown && normalize(markdown, workingDirectory);
  evidence.exchanges = exchangeText ? JSON.parse(exchangeText) : null;
  // 报告中的时间等动态字段与进程输出使用同样的规范化规则。
  evidence.buildReport = JSON.parse(
    normalize(JSON.stringify(evidence.buildReport), workingDirectory)
  );
  return { evidence, report, markdown };
}

/** 所有创建出的文件都局限于独占临时目录；即使断言失败也清理该目录。 */
async function withFixture(failAssertion: boolean, run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), 'koa-build-workflow-e2e-'));
  try {
    await createFixture(directory, failAssertion);
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

afterAll(async () => {
  await mkdir(artifactDirectory, { recursive: true });
  const artifact = {
    complete: results.length === 9,
    passed: results.length === 9 && results.every((result) => result.passed),
    results,
    commands: ['node scripts/build.mjs'],
    processes,
    replay,
    scope: '独立临时项目执行真实编译、别名重写、Vitest 和 TCP HTTP 验收；不递归调用仓库完整测试。',
  };
  const file = path.join(artifactDirectory, 'workflow-contract.json');
  await writeFile(file, JSON.stringify(artifact, null, 2) + '\n');
  await writeFile(
    path.join(artifactDirectory, 'README.md'),
    [
      '# 构建工作流 E2E 工件',
      '',
      `定向重跑：\`${replay}\`。完整验收：\`pnpm build\`。`,
      '',
      '`workflow-contract.json` 记录用例结果、子构建命令、标准化输出、构建报告和实际 HTTP 请求响应。',
      '完整性以 complete 为准；passed 表示全部九个预期行为均验证通过。',
      'FLOW-002 故意引入类型错误；FLOW-003 故意引入 HTTP 契约断言错误。它们的子构建应返回失败。',
      '每次运行重新创建临时项目，执行真实 TypeScript、tsc-alias、Vitest 和 TCP HTTP 请求，随后清理。',
      '临时项目只软链已安装的 node_modules，不加载本仓库完整测试，也不依赖本地 .env。',
      '',
    ].join('\n')
  );
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(artifact);
});

describe('构建与 E2E 报告工作流', () => {
  scenario('FLOW-001', '真实编译、别名加载和 HTTP 验收成功后打印本次报告', async () => {
    await withFixture(false, async (directory) => {
      const { evidence, report, markdown } = await runBuild('FLOW-001', directory);
      expect(evidence.exitCode, evidence.stderr).toBe(0);
      expect(evidence.buildReport).toMatchObject({
        status: 'passed',
        phase: 'e2e',
        e2e: 'passed',
        exitCode: 0,
      });
      expect(evidence.stdout).toContain('PROBE-001');
      expect(evidence.stdout).toMatch(/E2E.*报告/);
      expect(report?.success).toBe(true);
      expect(report?.numFailedTests).toBe(0);
      expect(report!.numPassedTests).toBeGreaterThan(0);
      expect(markdown).toContain('PROBE-001');
      expect(evidence.exchanges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: 200,
            response: expect.objectContaining({ body: { age: 23, ids: [1, 0, 3] } }),
          }),
          expect.objectContaining({
            status: 400,
            response: expect.objectContaining({ code: 400 }),
          }),
        ])
      );
    });
  });

  scenario('FLOW-002', '编译失败时拒绝旧报告并明确说明 E2E 未执行', async () => {
    await withFixture(false, async (directory) => {
      await Promise.all([
        writeFile(
          path.join(directory, 'src/compile-error.ts'),
          "export const invalid: number = 'not a number';\n"
        ),
        writeFile(
          path.join(directory, 'artifacts/e2e/report.json'),
          JSON.stringify({ stale: true })
        ),
        writeFile(path.join(directory, 'artifacts/e2e/report.md'), 'STALE_REPORT_DO_NOT_REUSE'),
      ]);
      const { evidence, report, markdown } = await runBuild('FLOW-002', directory);
      expect(evidence.exitCode).not.toBe(0);
      expect(evidence.exitCode).not.toBeNull();
      expect(evidence.buildReport).toMatchObject({
        status: 'failed',
        phase: 'typescript',
        e2e: 'not_run',
      });
      expect(evidence.stdout + evidence.stderr).toContain('E2E 未执行');
      expect(report).toBeNull();
      expect(markdown).toContain('E2E 未执行');
      expect(markdown).not.toContain('STALE_REPORT_DO_NOT_REUSE');
      expect(evidence.exchanges).toBeNull();
    });
  });

  scenario('FLOW-003', '真实 HTTP 契约失败时构建返回失败并报告具体断言', async () => {
    await withFixture(true, async (directory) => {
      const { evidence, report, markdown } = await runBuild('FLOW-003', directory);
      expect(evidence.exitCode).not.toBe(0);
      expect(evidence.exitCode).not.toBeNull();
      expect(evidence.buildReport).toMatchObject({ status: 'failed', phase: 'e2e', e2e: 'failed' });
      expect(evidence.stdout + evidence.stderr).toContain('PROBE-001');
      expect(report?.success).toBe(false);
      expect(report!.numFailedTests).toBeGreaterThan(0);
      const failure = report!.testResults
        .flatMap((suite) => suite.assertionResults)
        .find((assertion) => assertion.fullName.includes('PROBE-001'));
      expect(failure?.status).toBe('failed');
      expect(failure?.failureMessages.join('\n')).toContain('AssertionError');
      expect(failure?.failureMessages.join('\n')).toContain('http.test.mjs:');
      expect(markdown).toContain('PROBE-001');
      expect(evidence.exchanges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: 200,
            response: expect.objectContaining({ body: { age: 23, ids: [1, 0, 3] } }),
          }),
        ])
      );
    });
  });

  scenario('FLOW-004', '浏览器和 SSR 构建分别失败时阻断验收且不沿用旧报告', async () => {
    for (const [entry, phase] of [['client', 'web-client'], ['server', 'web-server']]) {
      await withFixture(false, async (directory) => {
        // TS 不解析普通 JS 的依赖，故障由真实 Vite 打包阶段检测。
        await writeFile(path.join(directory, `web/${entry}.tsx`), "import './missing-asset.css'; export const render = () => '';\n");
        await writeFile(path.join(directory, 'artifacts/e2e/report.json'), JSON.stringify({ stale: true }));
        const { evidence, report, markdown } = await runBuild(`FLOW-004-${entry}`, directory);
        expect(evidence.exitCode).not.toBe(0);
        expect(evidence.buildReport).toMatchObject({ status: 'failed', phase, e2e: 'not_run' });
        expect(report).toBeNull();
        expect(markdown).toContain('E2E 未执行');
        expect(evidence.exchanges).toBeNull();
      });
    }
  });

  scenario('FLOW-005', '真实成功 HTTP 用例不能掩盖 skipped、todo 或 focused 用例', async () => {
    for (const mode of ['skip', 'todo', 'only']) {
      await withFixture(false, async (directory) => {
        await writeFile(path.join(directory, 'tests/incomplete.test.mjs'),
          `import { it, expect } from 'vitest'; it.${mode}('PROBE-002 incomplete', () => expect(true).toBe(true));\n`);
        const { evidence } = await runBuild(`FLOW-005-${mode}`, directory);
        expect(evidence.exitCode).not.toBe(0);
        expect(evidence.buildReport).toMatchObject({ status: 'failed', phase: 'e2e', e2e: 'failed' });
      });
    }
  });

  scenario('FLOW-006', '删除源码后重建不能遗留可执行旧文件且迁移保持原样', async () => {
    await withFixture(false, async (directory) => {
      await mkdir(path.join(directory, 'drizzle'));
      await writeFile(path.join(directory, 'drizzle/keep.sql'), 'SELECT 1;\n');
      await writeFile(path.join(directory, 'src/removed.ts'), 'export const removed = true;\n');
      expect((await runBuild('FLOW-006-before', directory)).evidence.exitCode).toBe(0);
      expect(await optionalFile(path.join(directory, 'dist/removed.js'))).not.toBeNull();
      await rm(path.join(directory, 'src/removed.ts'));
      expect((await runBuild('FLOW-006-after', directory)).evidence.exitCode).toBe(0);
      expect(await optionalFile(path.join(directory, 'dist/removed.js'))).toBeNull();
      expect(await readFile(path.join(directory, 'drizzle/keep.sql'), 'utf8')).toBe('SELECT 1;\n');
    });
  });

  scenario('FLOW-007', '测试类型错误在执行 E2E 前阻断，不能复用上次通过报告', async () => {
    await withFixture(false, async (directory) => {
      await writeFile(path.join(directory, 'tests/types.ts'), "export const checked: number = 'invalid';\n");
      await writeFile(path.join(directory, 'artifacts/e2e/report.json'), '{"success":true}');
      const { evidence, report } = await runBuild('FLOW-007', directory);
      expect(evidence.exitCode).not.toBe(0);
      expect(evidence.buildReport).toMatchObject({ status: 'failed', phase: 'test-types', e2e: 'not_run' });
      expect(report).toBeNull();
      expect(evidence.stdout + evidence.stderr).toContain('E2E 未执行');
    });
  });

  scenario('FLOW-008', '真实 HTTP 通过也必须拒绝缺失、损坏或不完整的契约工件', async () => {
    for (const content of [null, 'not-json', '{"complete":false,"results":[]}']) {
      await withFixture(false, async (directory) => {
        await writeFile(path.join(directory, 'tests/acceptance.json'), JSON.stringify({
          ids: ['PROBE-001'], contracts: ['required-contract.json'],
        }));
        const test = path.join(directory, 'tests/http.test.mjs');
        const source = await readFile(test, 'utf8');
        await writeFile(test, source + (content === null ? '' :
          `\nimport { afterAll } from 'vitest'; afterAll(() => writeFile('artifacts/e2e/required-contract.json', ${JSON.stringify(content)}));\n`));
        const { evidence } = await runBuild('FLOW-008', directory);
        expect(evidence.exitCode).not.toBe(0);
        expect(evidence.buildReport).toMatchObject({ status: 'failed', e2e: 'failed' });
      });
    }
  });

  scenario('FLOW-009', '完整通过后改动源码、产物或原生报告必须拒绝交付', async () => {
    await withFixture(false, async (directory) => {
      expect((await runBuild('FLOW-009', directory)).evidence.exitCode).toBe(0);
      for (const relative of ['src/transform.ts', 'dist/transform.js', 'artifacts/e2e/report.json']) {
        const file = path.join(directory, relative);
        const original = await readFile(file, 'utf8');
        try {
          await writeFile(file, original + '\n ');
          const result = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
            const child = spawn(process.execPath, ['scripts/package.mjs'], { cwd: directory });
            let stderr = '';
            child.stderr.on('data', (data) => { stderr += data.toString(); });
            child.once('error', reject);
            child.once('close', (code) => resolve({ code, stderr }));
          });
          expect(result.code).toBe(1);
          expect(result.stderr).toContain('交付被拒绝');
        } finally { await writeFile(file, original); }
      }
    });
  });
});
