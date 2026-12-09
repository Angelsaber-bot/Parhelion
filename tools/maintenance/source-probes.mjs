import fs from 'node:fs';
import path from 'node:path';

/** Source-text assertions depend on formatting; leave their inputs byte-stable. */
export function sourceProbeInputs(ts, root, sources) {
  const protectedFiles = new Set();
  function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'fixtures') continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { walk(file); continue; }
      if (!/\.[cm]?[jt]s$/.test(entry.name) || fs.statSync(file).size > 1_000_000) continue;
      const text = fs.readFileSync(file, 'utf8');
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      function visit(node) {
        if (ts.isStringLiteralLike(node) && /\.[cm]?[jt]s$/.test(node.text)) {
          const parent = node.parent;
          if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return;
          if (ts.isCallExpression(parent) && parent.expression.kind === ts.SyntaxKind.ImportKeyword) return;
          const target = path.resolve(path.dirname(file), node.text);
          const suffix = node.text.replace(/^(?:\.\.?\/|\/)+/, '');
          for (const candidate of sources) {
            if (candidate === target || candidate.endsWith('/' + suffix)) protectedFiles.add(candidate);
          }
        }
        if (ts.isTemplateExpression(node) && /\.[cm]?[jt]s/.test(node.getText(source))) {
          const pattern = node.getText(source).slice(1, -1).replace(/\$\{[^}]+\}/g, '*');
          const suffix = pattern.replace(/^(?:\.\.?\/|\/)+/, '');
          const regex = new RegExp('/' + suffix.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g,
            '\\$&')).join('.*') + '$');
          for (const candidate of sources) if (regex.test(candidate)) protectedFiles.add(candidate);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
  for (const directory of ['world/validation', 'arena-game/test', 'site/test']) walk(path.join(root, directory));
  return protectedFiles;
}
