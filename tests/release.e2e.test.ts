import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { createTestDatabase } from './helpers/database';
import { cleanup } from './helpers/cleanup';

// 交付失败方式：遗漏迁移 meta/SSR/manifest/运行依赖；夹带 .env 或测试；摘要无法校验；
// 迁移只在源码环境可执行；仅 /health 成功却 DB/SSR 不可用；重跑迁移破坏数据；
// 源码或 dist 在验收后变化仍可分发；进程退出后遗留连接。
const exec = promisify(execFile);
it('REL-001 候选部署包独立安装、校验、真实迁移、SSR/API 与重启持久化', async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'koa-release-'));
  const output = path.join(temporary, 'candidate');
  let database: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
  let child: ChildProcess | undefined;
  let stopped: Promise<void> | undefined;
  let stdout = '';
  let stderr = '';
  const evidence: unknown[] = [];
  let passed = false;
  const stop = async () => {
    if (!child || !stopped) return;
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const timer = setTimeout(() => child?.kill('SIGKILL'), 8000);
    try {
      await stopped;
    } finally {
      clearTimeout(timer);
    }
    expect(child.exitCode, stderr).toBe(0);
  };
  try {
    await exec(process.execPath, ['scripts/package.mjs', '--stage', output]);
    const manifest = JSON.parse(await readFile(path.join(output, 'release-manifest.json'), 'utf8'));
    expect(Object.keys(manifest.files)).toEqual(
      expect.arrayContaining([
        'dist/app.js',
        'dist/web/server/entry-server.mjs',
        'dist/web/client/.vite/manifest.json',
        'drizzle/meta/_journal.json',
        'package.json',
        'pnpm-lock.yaml',
      ])
    );
    expect(
      Object.keys(manifest.files).some(
        (name) => name === '.env' || name.startsWith('tests/') || name.startsWith('src/')
      )
    ).toBe(false);
    await exec(process.execPath, ['verify-release.mjs'], { cwd: output });
    await exec('pnpm', ['install', '--prod', '--frozen-lockfile', '--ignore-scripts'], {
      cwd: output,
      timeout: 120_000,
    });
    database = await createTestDatabase('release', { migrate: false });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...database.env,
      ENV: 'production',
      JWT_SECRET: 'release-e2e-only-secret',
      API_DOCS_ENABLED: 'false',
    };
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    for (let count = 0; count < 2; count++) {
      await exec(process.execPath, ['dist/db/migrate.js'], { cwd: output, env, timeout: 30_000 });
    }
    const start = async () => {
      stdout = '';
      stderr = '';
      child = spawn(
        process.execPath,
        [
          '-e',
          `
        const {createApp,disposeApp}=require('./dist/app/index.js');
        const app=createApp(); const server=app.listen(0,'127.0.0.1',()=>console.log('RELEASE_PORT:'+server.address().port));
        process.once('SIGTERM',()=>server.close(async()=>{await disposeApp(app);process.exit(0);}));
      `,
        ],
        { cwd: output, env, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      child.stdout!.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr!.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      stopped = new Promise<void>((resolve, reject) => {
        child!.once('error', reject);
        child!.once('close', () => resolve());
      });
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`release startup timeout: ${stderr}`)),
          15_000
        );
        child!.stdout!.on('data', () => {
          const match = stdout.match(/RELEASE_PORT:(\d+)/);
          if (match) {
            clearTimeout(timer);
            resolve(`http://127.0.0.1:${match[1]}`);
          }
        });
        void stopped!.then(() => {
          clearTimeout(timer);
          reject(new Error(`release exited: ${stderr}`));
        }, reject);
      });
    };
    let url = await start();
    const created = await (
      await fetch(`${url}/api/todos`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: '部署包 <持久化> & 校验' }),
      })
    ).json();
    expect(created.code).toBe(0);
    await stop();
    url = await start();
    const home = await fetch(url);
    const html = await home.text();
    expect(home.status).toBe(200);
    expect(html).toContain('部署包 &lt;持久化&gt; &amp; 校验');
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
    expect(assets.length).toBeGreaterThan(1);
    for (const asset of assets) expect((await fetch(`${url}${asset}`)).status).toBe(200);
    expect((await (await fetch(`${url}/docs`)).json()).code).toBe(404);
    evidence.push({
      installedProductionDependencies: true,
      repeatedMigration: true,
      restarted: true,
      ssrStatus: home.status,
      assets: assets.length,
    });
    await stop();
    // 校验器必须拒绝被修改的产物，而不是只打印一份静态摘要。
    await writeFile(path.join(output, 'dist/app.js'), '// tampered\n');
    await expect(
      exec(process.execPath, ['verify-release.mjs'], { cwd: output })
    ).rejects.toMatchObject({ code: 1 });
    for (const invalid of [{}, { ...manifest, files: {} }]) {
      await writeFile(path.join(output, 'release-manifest.json'), JSON.stringify(invalid));
      await expect(
        exec(process.execPath, ['verify-release.mjs'], { cwd: output })
      ).rejects.toMatchObject({ code: 1 });
    }
    passed = true;
  } finally {
    await cleanup(
      stop,
      async () => {
        await database?.close();
      },
      () => rm(temporary, { recursive: true, force: true }),
      async () => {
        await mkdir('artifacts/e2e/release', { recursive: true });
        await writeFile(
          'artifacts/e2e/release/release-contract.json',
          JSON.stringify(
            {
              complete: true,
              results: [{ id: 'REL-001', passed }],
              evidence,
              replay: 'pnpm compile && pnpm exec vitest run tests/release.e2e.test.ts',
            },
            null,
            2
          )
        );
      }
    );
  }
}, 240_000);
