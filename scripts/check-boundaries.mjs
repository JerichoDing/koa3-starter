import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';

const root = path.resolve(process.argv[2] ?? '.');
const sourceRoot = path.join(root, 'src');
const boundaryRoots = ['web', 'shared'];
const violations = [];

async function files(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const current = path.join(directory, entry.name);
      return entry.isDirectory() ? files(current) : [current];
    })
  );
  return nested.flat().filter((file) => /\.(ts|tsx)$/.test(file));
}

function moduleViolation(specifier, file) {
  if (specifier.startsWith('@/') || specifier.startsWith('.')) {
    const resolved = specifier.startsWith('@/')
      ? path.resolve(sourceRoot, specifier.slice(2))
      : path.resolve(path.dirname(file), specifier);
    const relative = path.relative(sourceRoot, resolved);
    const destination = relative.split(path.sep)[0];
    const origin = path.relative(sourceRoot, file).split(path.sep)[0];
    return destination !== 'shared' && !(origin === 'web' && destination === 'web');
  }
  // 跨端代码的外部运行时依赖明确限定为当前 React 栈；新增包必须显式审阅其浏览器兼容性。
  return !/^(react|react-dom)(\/|$)/.test(specifier);
}

for (const boundary of boundaryRoots) {
  for (const file of await files(path.join(sourceRoot, boundary))) {
    const source = ts.createSourceFile(
      file,
      await readFile(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true
    );
    function visit(node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const specifier = node.moduleSpecifier?.text;
        if (specifier && moduleViolation(specifier, file)) violations.push(`${file}: ${specifier}`);
      }
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          node.expression.getText(source) === 'require')
      ) {
        const argument = node.arguments[0];
        const specifier = argument && ts.isStringLiteral(argument) ? argument.text : '<dynamic>';
        if (!argument || !ts.isStringLiteral(argument) || moduleViolation(specifier, file)) {
          violations.push(`${file}: ${specifier}`);
        }
      }
      if (ts.isImportTypeNode(node)) {
        const literal = ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
        if (literal && ts.isStringLiteral(literal) && moduleViolation(literal.text, file)) {
          violations.push(`${file}: ${literal.text}`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
}

if (violations.length) {
  console.error('跨端边界检查失败');
  for (const violation of violations) console.error(`- ${violation}`);
  process.exitCode = 1;
} else {
  console.log('跨端边界检查通过');
}
