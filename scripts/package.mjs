import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inputs, snapshot, identical, sha256 } from './evidence.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--stage' || !args[1])) {
  throw new Error('用法: node scripts/package.mjs [--stage 新建候选目录]');
}
const stageArgument = args[0] === '--stage' ? args[1] : undefined;
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const output = path.join(root, 'artifacts/release');
let build;
if (!stageArgument) {
  build = JSON.parse(await readFile(path.join(root, 'artifacts/e2e/build-report.json'), 'utf8'));
  const proof = build.verification;
  const acceptance = JSON.parse(await readFile(path.join(root, 'tests/acceptance.json'), 'utf8'));
  if (
    build.status !== 'passed' ||
    build.e2e !== 'passed' ||
    build.exitCode !== 0 ||
    !proof ||
    !identical(proof.inputs, await snapshot(root, inputs)) ||
    !identical(proof.dist, await snapshot(root, ['dist'])) ||
    proof.report !== sha256(await readFile(path.join(root, 'artifacts/e2e/report.json'))) ||
    !identical(
      proof.contracts,
      await snapshot(path.join(root, 'artifacts/e2e'), acceptance.contracts)
    )
  ) {
    throw new Error('交付被拒绝：需要当前源码与产物的完整 pnpm build 验收，且工件未被修改');
  }
}
const temporary = stageArgument ? undefined : await mkdtemp(path.join(os.tmpdir(), 'koa-release-'));
const stage = stageArgument ? path.resolve(stageArgument) : path.join(temporary, packageJson.name);

// 候选目录必须是新目录，不允许通过任意参数删除已有文件。
try {
  await mkdir(stage);
  await snapshot(root, ['dist', 'drizzle', 'public']);
  for (const source of ['dist', 'drizzle', 'public']) {
    try {
      await cp(path.join(root, source), path.join(stage, source), { recursive: true });
    } catch (error) {
      if (error.code !== 'ENOENT' || source !== 'public') throw error;
    }
  }
  await cp(path.join(root, 'package.json'), path.join(stage, 'package.json'));
  await cp(path.join(root, 'pnpm-lock.yaml'), path.join(stage, 'pnpm-lock.yaml'));
  await cp(path.join(root, 'scripts/verify-release.mjs'), path.join(stage, 'verify-release.mjs'));
  await cp(path.join(root, '.env.example'), path.join(stage, '.env.example'));
  await cp(path.join(root, 'docs/deployment.md'), path.join(stage, 'DEPLOYMENT.md'));
  if (build)
    await writeFile(path.join(stage, 'acceptance.json'), JSON.stringify(build, null, 2) + '\n');

  const manifestFiles = await snapshot(stage, await readdir(stage));
  const manifest = {
    schemaVersion: 1,
    package: packageJson.name,
    version: packageJson.version,
    acceptance: build ? 'verified' : 'candidate-not-for-distribution',
    generatedAt: new Date().toISOString(),
    files: manifestFiles,
  };
  await writeFile(
    path.join(stage, 'release-manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n'
  );
  const verified = spawnSync(process.execPath, [path.join(stage, 'verify-release.mjs')], {
    cwd: stage,
    stdio: 'inherit',
  });
  if (verified.status !== 0) throw new Error('候选交付包未通过文件校验');

  if (!stageArgument) {
    await rm(output, { recursive: true, force: true });
    await mkdir(output, { recursive: true });
    const archive = path.join(output, `${packageJson.name}-${packageJson.version}.tar.gz`);
    const tar = spawnSync(
      'tar',
      ['-czf', archive, '-C', path.dirname(stage), path.basename(stage)],
      { stdio: 'inherit' }
    );
    if (tar.status !== 0) throw new Error('归档命令失败');
    const digest = sha256(await readFile(archive));
    await writeFile(`${archive}.sha256`, `${digest}  ${path.basename(archive)}\n`);
    await cp(path.join(stage, 'DEPLOYMENT.md'), path.join(output, 'DEPLOYMENT.md'));
    console.log(`交付包: ${archive}`);
  }
} finally {
  if (temporary) await rm(temporary, { recursive: true, force: true });
}
