import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(process.argv[2] ?? '.');
const manifest = JSON.parse(await readFile(path.join(root, 'release-manifest.json'), 'utf8'));
const errors = [];
const required = [
  'dist/app.js',
  'dist/app/index.js',
  'dist/db/migrate.js',
  'dist/web/server/entry-server.mjs',
  'dist/web/client/.vite/manifest.json',
  'dist/web/client/index.html',
  'drizzle/meta/_journal.json',
  'package.json',
  'pnpm-lock.yaml',
  'verify-release.mjs',
  '.env.example',
  'DEPLOYMENT.md',
];
if (
  manifest.schemaVersion !== 1 ||
  !['verified', 'candidate-not-for-distribution'].includes(manifest.acceptance) ||
  typeof manifest.files !== 'object' ||
  manifest.files === null ||
  Array.isArray(manifest.files)
) {
  throw new Error('无效的交付 manifest');
}
if (manifest.acceptance === 'verified') required.push('acceptance.json');
for (const file of required) {
  if (!Object.hasOwn(manifest.files, file)) errors.push(`缺少必需交付文件摘要: ${file}`);
}
for (const [relative, expected] of Object.entries(manifest.files)) {
  try {
    if (
      path.isAbsolute(relative) ||
      relative.includes('\\') ||
      relative.split('/').some((part) => part === '..' || part === '.' || !part) ||
      typeof expected !== 'string' ||
      !/^[a-f0-9]{64}$/.test(expected)
    ) {
      throw new Error('无效路径或摘要');
    }
    let ancestor = root;
    for (const part of relative.split('/')) {
      ancestor = path.join(ancestor, part);
      if ((await lstat(ancestor)).isSymbolicLink()) throw new Error('不允许符号链接');
    }
    const actual = createHash('sha256')
      .update(await readFile(path.join(root, relative)))
      .digest('hex');
    if (actual !== expected) errors.push(`校验和不匹配: ${relative}`);
  } catch {
    errors.push(`无法读取交付文件: ${relative}`);
  }
}
if (errors.length) {
  console.error('交付包校验失败');
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  console.log(
    `交付包校验通过: ${Object.keys(manifest.files).length} 个文件 (${manifest.acceptance})`
  );
}
