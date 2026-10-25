import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export const inputs = [
  'src',
  'tests',
  'scripts',
  'drizzle',
  'public',
  '.github',
  '.env.example',
  'README.md',
  'docs/deployment.md',
  'package.json',
  'pnpm-lock.yaml',
  'tsconfig.json',
  'tsconfig.web.json',
  'tsconfig.tests.json',
  'vite.config.mts',
  'vitest.config.ts',
  'vitest.config.mjs',
  'eslint.config.mjs',
];
export function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

/** 枚举受验收管理的文件，拒绝符号链接；缺失的可选输入也通过集合差异被检测。 */
export async function snapshot(root, entries) {
  const hashes = {};
  async function visit(relative) {
    const absolute = path.join(root, relative);
    const stat = await lstat(absolute).catch((error) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new Error(`验收输入不可为符号链接: ${relative}`);
    if (stat.isDirectory()) {
      for (const entry of (await readdir(absolute)).sort()) {
        if (entry === '.DS_Store') continue;
        await visit(path.posix.join(relative, entry));
      }
    } else if (stat.isFile()) hashes[relative] = sha256(await readFile(absolute));
  }
  for (const entry of [...entries].sort()) await visit(entry);
  return hashes;
}

export function identical(first, second) {
  return JSON.stringify(first) === JSON.stringify(second);
}
