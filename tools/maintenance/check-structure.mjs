import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadTypeScript, projectRoot } from './typescript-api.mjs';

const ts = loadTypeScript();
const moves = JSON.parse(fs.readFileSync(path.join(projectRoot, 'docs/maintenance/path-migrations.json'), 'utf8'));
const files = [...new Set(execFileSync('git',
  ['ls-files',
    '-co',
    '--exclude-standard',
    '-z'],
  {
    cwd: projectRoot,
    encoding: 'utf8'
  }).split('\0'))].filter(Boolean);
const codeRoots = ['world/src/',
  'world/tools/',
  'world/validation/',
  'arena-game/src/',
  'arena-game/shared/',
  'arena-game/server/',
  'arena-game/worker/',
  'arena-game/scripts/',
  'arena-game/tools/',
  'arena-game/test/',
  'shared-client/',
  'site/scripts/',
  'site/web/',
  'site/test/',
  'tools/'];
const errors = [];
let checked = 0;
let imports = 0;

function fileExists(name) {
  return fs.existsSync(name) && fs.statSync(name).isFile();
}
function resolveRelative(file, specifier) {
  const base = path.resolve(path.dirname(file), specifier.replace(/[?#].*$/, ''));
  return [base,
    `${base}.ts`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.json`,
    `${base}/index.ts`,
    `${base}/index.js`,
    ...(base.endsWith('.js') ? [base.slice(0,
      -3) + '.ts'] : [])].some(fileExists);
}

for (const [oldName, newName] of Object.entries(moves)) {
  if (fs.existsSync(path.join(projectRoot, oldName))) errors.push(`Old source still exists: ${oldName}`);
  if (!fileExists(path.join(projectRoot, newName))) errors.push(`Missing migration target: ${newName}`);
}
for (const name of files) {
  const file = path.join(projectRoot, name);
  if (!(codeRoots.some(root => name.startsWith(root)) ||
    ['world/vite.config.ts', 'arena-game/vite.config.ts'].includes(name)) ||
    !/\.[cm]?[jt]s$/.test(name)) continue;
  if (/(?:^|\/)(?:node_modules|dist|vendor|fixtures|checkpoints|\.wrangler|\.scratch)(?:\/|$)/.test(name)) continue;
  if (!fileExists(file) || fs.statSync(file).size > 1_000_000) continue;
  const text = fs.readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  checked++;
  for (const diagnostic of source.parseDiagnostics) {
    const location = source.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    errors.push(`${name}:${location.line + 1}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
  }
  function visit(node) {
    if (ts.isStringLiteralLike(node)) {
      const parent = node.parent;
      const moduleReference = (ts.isImportDeclaration(parent) ||
        ts.isExportDeclaration(parent)) &&
        parent.moduleSpecifier === node ||
        ts.isCallExpression(parent) &&
        (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
          parent.expression.getText(source) === 'require') &&
        parent.arguments[0] === node;
      if (moduleReference && node.text.startsWith('.')) {
        imports++;
        if (!resolveRelative(file, node.text)) errors.push(`${name}: unresolved ${node.text}`);
      }
      for (const oldName of Object.keys(moves)) {
        const references = [oldName,
          ...(oldName.startsWith('arena-game/') ||
            oldName.startsWith('world/') ? [oldName.slice(oldName.indexOf('/') + 1)] : [])];
        for (const reference of references) if (node.text.includes(reference)) errors.push(`${name}: stale path ${reference}`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

const docs = ['README.md',
  'ARCHITECTURE.md',
  'DEVELOPMENT.md',
  'docs/README.md',
  'docs/PROJECT_GUIDE.md',
  'docs/PROJECT_OVERVIEW.md',
  'shared-client/README.md',
  'arena-game/src/README.md',
  'arena-game/shared/README.md',
  'arena-game/shared/ai/README.md',
  'arena-game/scripts/README.md',
  'world/src/README.md'];
let links = 0;
for (const name of docs) {
  const text = fs.readFileSync(path.join(projectRoot, name), 'utf8');
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = match[1];
    if (/^(?:[a-z]+:|#)/i.test(target)) continue;
    links++;
    if (!fs.existsSync(path.resolve(projectRoot,
      path.dirname(name),
      target.split('#')[0]))) errors.push(`${name}: broken link ${target}`);
  }
}
if (errors.length) {
  console.error([...new Set(errors)].slice(0, 60).join('\n'));
  console.error(`${errors.length} structure errors.`);
  process.exitCode = 1;
} else {
  console.log(`${Object.keys(moves).length} migrations, ${checked} source files, ${imports} relative imports, ${links} document links checked.`);
}
