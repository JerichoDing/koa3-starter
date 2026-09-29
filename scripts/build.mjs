import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const directory = path.join(root, 'artifacts/e2e');
const reportPath = path.join(directory, 'report.json');
const outcome = { status: 'failed', phase: 'typescript', e2e: 'not_run', exitCode: 1 };
let report;
let reason = '';
const compileOnly = process.argv.includes('--compile-only');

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
    JSON.stringify({ ...outcome, summary, reason, command: compileOnly ? 'pnpm compile' : 'pnpm build' }, null, 2) + '\n'
  );
  console.log(`\nE2E 验收报告\n${summary}`);
  if (reason) console.error(reason);
  console.log(`构建结果：${outcome.status}；退出码：${outcome.exitCode}`);
  console.log(`详细报告：${path.join(directory, 'report.md')}`);
}

await mkdir(directory, { recursive: true });
// 仅清理本脚本管理的总体报告，其余请求响应证据由各 E2E 覆写。
for (const filename of ['report.json', 'report.md', 'build-report.json']) {
  await rm(path.join(directory, filename), { force: true });
}
try {
  for (const [phase, packageName, binary, args] of [
    ['typescript', 'typescript', 'tsc', []],
    ['aliases', 'tsc-alias', 'tsc-alias', []],
    ['web-types', 'typescript', 'tsc', ['-p', 'tsconfig.web.json', '--noEmit']],
    ['web-client', 'vite', 'vite', ['build']],
    ['web-server', 'vite', 'vite', ['build', '--ssr']],
    ...(compileOnly ? [] : [['e2e', 'vitest', 'vitest', ['run']]]),
  ]) {
    outcome.phase = phase;
    if (phase === 'e2e') outcome.e2e = 'failed';
    console.log(`\n[build] ${binary} ${args.join(' ')}`.trimEnd());
    outcome.exitCode = run(packageName, binary, args);
    if (outcome.exitCode !== 0) break;
  }
  if (compileOnly && outcome.exitCode === 0) outcome.status = 'compiled';
  if (outcome.phase === 'e2e') {
    report = JSON.parse(await readFile(reportPath, 'utf8'));
    // 原生报告也必须成功；收集/钩子错误可能没有对应的失败用例。
    if (outcome.exitCode === 0 && report.success === true) {
      outcome.e2e = 'passed';
      outcome.status = 'passed';
    } else {
      outcome.exitCode ||= 1;
    }
  }
} catch (error) {
  outcome.exitCode ||= 1;
  reason = String(error);
} finally {
  await writeReports();
  process.exitCode = outcome.exitCode;
}
