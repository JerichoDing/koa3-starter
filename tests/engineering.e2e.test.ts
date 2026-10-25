import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, expect, it } from 'vitest';
import { cleanup } from './helpers/cleanup';

// 隔离工程失败方式：只检查 import 漏掉 re-export/dynamic import/require；别名或相对
// 路径绕过；类型引用拉入服务端配置；清理首项失败或同步 throw 阻断后续释放；工件未落盘。
const results: { id: string; passed: boolean; evidence?: unknown; error?: string }[] = [];
const exec = promisify(execFile);

it('BOUND-001 真实跨端检查命令拒绝多种导入越界，允许 React 与共享 DTO', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'koa-boundaries-'));
  const evidence: unknown[] = [];
  let passed = false;
  try {
    await mkdir(path.join(root, 'src/web'), { recursive: true });
    await mkdir(path.join(root, 'src/shared'), { recursive: true });
    await writeFile(path.join(root, 'src/shared/todo.ts'), 'export type Todo = { title: string };');
    const file = path.join(root, 'src/web/probe.tsx');
    for (const source of [
      "import { readFile } from 'node:fs';",
      "export { config } from '../config';",
      "const database = import('@/db/Database');",
      "const fs = require('fs');",
      "import type { Database } from '../db/Database';",
      "const moduleName = 'node:fs'; import(moduleName);",
    ]) {
      await writeFile(file, source);
      const result = await exec(process.execPath, ['scripts/check-boundaries.mjs', root]).then(
        (output) => ({ code: 0, ...output }),
        (error) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr })
      );
      evidence.push({ source, code: result.code });
      expect(result.code, source).not.toBe(0);
      expect(result.stderr).toContain('跨端边界');
    }
    await writeFile(
      file,
      "import { useState } from 'react'; import type { Todo } from '../shared/todo';"
    );
    await exec(process.execPath, ['scripts/check-boundaries.mjs', root]);
    passed = true;
  } finally {
    await rm(root, { recursive: true, force: true });
    results.push({ id: 'BOUND-001', passed, evidence });
  }
});

it('CLEAN-001 同步与异步释放失败仍回收真实 TCP、临时目录并保留错误', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'koa-cleanup-'));
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  let passed = false;
  try {
    const error = await cleanup(
      () => {
        throw new Error('trace failure');
      },
      async () => {
        throw new Error('context failure');
      },
      () =>
        new Promise<void>((resolve, reject) =>
          server.close((failure) => (failure ? reject(failure) : resolve()))
        ),
      () => rm(directory, { recursive: true, force: true })
    ).catch((failure) => failure);
    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors.map((item: Error) => item.message)).toEqual([
      'trace failure',
      'context failure',
    ]);
    expect(server.listening).toBe(false);
    await expect(readFile(path.join(directory, 'missing'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    passed = true;
  } finally {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
    results.push({ id: 'CLEAN-001', passed });
  }
});

afterAll(async () => {
  await mkdir('artifacts/e2e/engineering', { recursive: true });
  await writeFile(
    'artifacts/e2e/engineering/engineering-contract.json',
    JSON.stringify(
      {
        complete: results.length === 2,
        results,
        replay: 'pnpm exec vitest run tests/engineering.e2e.test.ts',
      },
      null,
      2
    )
  );
});
