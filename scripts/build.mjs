import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inputs, snapshot, identical, sha256 } from './evidence.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const directory = path.join(root, 'artifacts/e2e');
const reportPath = path.join(directory, 'report.json');
const outcome = { status: 'failed', phase: 'typescript', e2e: 'not_run', exitCode: 1 };
let report;
let reason = '';
const compileOnly = process.argv.includes('--compile-only');
const distDirectory = path.join(root, 'dist');
const acceptancePath = path.join(root, 'tests/acceptance.json');
let verification;
let acceptance;
let initialInputs;
let compiledFiles;

/** 通过当前 Node 执行已安装工具，继承终端以保留诊断；任何退出信号也视为失败。 */
function run(packageName, binary, args = []) {
  const manifestPath = require.resolve(`${packageName}/package.json`);
  const manifest = require(manifestPath);
  const entry = path.resolve(path.dirname(manifestPath), manifest.bin[binary]);
  const result = spawnSync(process.execPath, [entry, ...args], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.signal) reason = `${binary} 被信号 ${result.signal} 中止`;
  return result.status ?? 1;
}

/** 将本次原生结果写成人类报告；编译失败时明确说明未执行，不能复用旧结果。 */
async function writeReports() {
  const summary = report
    ? `共 ${report.numTotalTests} 项：通过 ${report.numPassedTests}，失败 ${report.numFailedTests}，跳过 ${report.numPendingTests}，待办 ${report.numTodoTests}`
    : outcome.e2e === 'not_run'
      ? (outcome.status === 'compiled' ? 'E2E 未执行：本次仅编译产物。' : 'E2E 未执行：编译阶段失败。')
      : 'E2E 失败：未生成可读取的测试报告。';
  const lines = [
    '# E2E 验收报告',
    '',
    `构建结果：${outcome.status}；阶段：${outcome.phase}；退出码：${outcome.exitCode}。`,
    '',
    summary,
    '',
    '重跑：`pnpm build`（重新编译并运行完整 E2E）。用例步骤见 `tests/README.md`。',
  ];
  if (reason) lines.push('', reason);
  if (report) {
    lines.push('', '| 用例 | 结果 | 耗时 (ms) |', '| --- | --- | --- |');
    for (const file of report.testResults) {
      for (const test of file.assertionResults) {
        const title = test.fullName.replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
        lines.push(`| ${title} | ${test.status} | ${test.duration?.toFixed(2) ?? '—'} |`);
      }
    }
    for (const file of report.testResults) {
      const failures = [file.message];
      for (const test of file.assertionResults) {
        for (const message of test.failureMessages ?? [])
          failures.push(`${test.fullName}\n${message}`);
      }
      if (failures.some(Boolean)) {
        lines.push(
          '',
          `## ${path.relative(root, file.name)}`,
          '',
          ...failures.filter(Boolean).map((message) =>
            message
              .split('\n')
              .map((line) => `    ${line}`)
              .join('\n')
          )
        );
      }
    }
  }
  await writeFile(path.join(directory, 'report.md'), lines.join('\n') + '\n');
  await writeFile(
    path.join(directory, 'build-report.json'),
    JSON.stringify({ ...outcome, summary, reason, verification, command: compileOnly ? 'pnpm compile' : 'pnpm build' }, null, 2) + '\n'
  );
  console.log(`\nE2E 验收报告\n${summary}`);
  if (reason) console.error(reason);
  console.log(`构建结果：${outcome.status}；退出码：${outcome.exitCode}`);
  console.log(`详细报告：${path.join(directory, 'report.md')}`);
}

async function checkAcceptanceArtifacts() {
  const assertions = report.testResults.flatMap((file) => file.assertionResults ?? []);
  const names = assertions.map((test) => test.fullName.match(/\b[A-Z]+-\d{3}\b/)?.[0]);
  const missingNames = acceptance.ids.filter((id) => names.filter((name) => name === id).length !== 1);
  if (names.length !== acceptance.ids.length) missingNames.push('用例总数与验收清单不一致');
  const missingContracts = [];
  const incompleteContracts = [];
  for (const relative of acceptance.contracts) {
    const file = path.join(directory, relative);
    try {
      const contract = JSON.parse(await readFile(file, 'utf8'));
      if (contract.complete !== true) incompleteContracts.push(relative);
      const results = contract.results ?? [];
      if (!Array.isArray(results) || !results.length || results.some((result) => result.passed !== true)) incompleteContracts.push(relative);
    } catch {
      missingContracts.push(relative);
    }
  }
  if (missingNames.length || missingContracts.length || incompleteContracts.length) {
    throw new Error(JSON.stringify({ missingNames, missingContracts, incompleteContracts }));
  }
}

await mkdir(directory, { recursive: true });
// 仅清理本脚本管理的总体报告，其余请求响应证据由各 E2E 覆写。
for (const filename of ['report.json', 'report.md', 'build-report.json']) {
  await rm(path.join(directory, filename), { force: true });
}
try {
  initialInputs = await snapshot(root, inputs);
  acceptance = JSON.parse(await readFile(acceptancePath, 'utf8'));
  for (const relative of acceptance.contracts) await rm(path.join(directory, relative), { force: true });
  await rm(distDirectory, { recursive: true, force: true });
  for (const [phase, packageName, binary, args] of [
    ['typescript', 'typescript', 'tsc', []],
    ['aliases', 'tsc-alias', 'tsc-alias', []],
    ['web-types', 'typescript', 'tsc', ['-p', 'tsconfig.web.json', '--noEmit']],
    ['test-types', 'typescript', 'tsc', ['-p', 'tsconfig.tests.json', '--noEmit']],
    ['web-client', 'vite', 'vite', ['build']],
    ['web-server', 'vite', 'vite', ['build', '--ssr']],
    ...(compileOnly ? [] : [['e2e', 'vitest', 'vitest', ['run', '--allowOnly=false']]]),
  ]) {
    outcome.phase = phase;
    if (phase === 'e2e') {
      outcome.e2e = 'failed';
      compiledFiles = await snapshot(root, ['dist']);
    }
    console.log(`\n[build] ${binary} ${args.join(' ')}`.trimEnd());
    outcome.exitCode = run(packageName, binary, args);
    if (outcome.exitCode !== 0) break;
  }
  if (compileOnly && outcome.exitCode === 0) outcome.status = 'compiled';
  if (outcome.phase === 'e2e') {
    try {
      const candidate = JSON.parse(await readFile(reportPath, 'utf8'));
      if (!Array.isArray(candidate?.testResults) ||
          candidate.testResults.some((file) => !Array.isArray(file.assertionResults) ||
            file.assertionResults.some((test) => typeof test.fullName !== 'string'))) {
        throw new Error('无效的 Vitest 报告结构');
      }
      report = candidate;
    } catch (error) {
      reason = `E2E 原生报告缺失或不可解析: ${String(error)}`;
      outcome.exitCode ||= 1;
      throw error;
    }
    const assertions = report.testResults?.flatMap((file) => file.assertionResults ?? []) ?? [];
    const complete =
      report.success === true &&
      report.numTotalTests > 0 &&
      report.numFailedTests === 0 &&
      report.numPendingTests === 0 &&
      report.numTodoTests === 0 &&
      assertions.length === report.numTotalTests &&
      assertions.every((test) => test.status === 'passed');
    // 原生报告也必须完整成功；skipped/todo/only/空报告不能冒充全量验收。
    if (outcome.exitCode === 0 && complete) {
      await checkAcceptanceArtifacts();
      if (!identical(initialInputs, await snapshot(root, inputs)) ||
          !identical(compiledFiles, await snapshot(root, ['dist']))) {
        throw new Error('验收期间源码或构建产物发生变化，必须重新构建');
      }
      verification = {
        inputs: initialInputs,
        dist: compiledFiles,
        report: sha256(await readFile(reportPath)),
        contracts: await snapshot(directory, acceptance.contracts),
      };
      outcome.e2e = 'passed';
      outcome.status = 'passed';
    } else {
      reason ||= 'E2E 报告未满足完整验收门禁：不得包含 skipped、todo、focused 或空用例。';
      outcome.exitCode ||= 1;
    }
  }
} catch (error) {
  outcome.exitCode ||= 1;
  reason ||= String(error);
} finally {
  await writeReports();
  process.exitCode = outcome.exitCode;
}
