import fs from 'node:fs';
import path from 'node:path';
import { sourceProbeInputs } from './source-probes.mjs';
import { loadTypeScript, projectRoot } from './typescript-api.mjs';

const ts = loadTypeScript();
const write = process.argv.includes('--write');
const roots = ['world/src',
  'arena-game/src',
  'arena-game/shared',
  'arena-game/server',
  'arena-game/worker',
  'shared-client',
  'site/scripts',
  'site/web',
  'tools/maintenance'];
const extensions = new Set(['.ts', '.mjs', '.js', '.css']);
const generated = new Set(['saberSoleGeometry.ts', 'playerSoleGeometry.ts']);
const excluded = new Set(['node_modules', 'dist', '.wrangler', 'vendor']);
const options = {
  indentSize: 2,
  tabSize: 2,
  convertTabsToSpaces: true,
  newLineCharacter: '\n',
  insertSpaceAfterCommaDelimiter: true,
  insertSpaceAfterSemicolonInForStatements: true,
  insertSpaceBeforeAndAfterBinaryOperators: true,
  insertSpaceAfterKeywordsInControlFlowStatements: true,
  insertSpaceAfterFunctionKeywordForAnonymousFunctions: true,
  insertSpaceAfterOpeningAndBeforeClosingNonemptyBraces: true,
  insertSpaceAfterOpeningAndBeforeClosingNonemptyBrackets: false,
  insertSpaceAfterOpeningAndBeforeClosingNonemptyParenthesis: false,
  placeOpenBraceOnNewLineForFunctions: false,
  placeOpenBraceOnNewLineForControlBlocks: false,
};

function filesBelow(directory) {
  return fs.readdirSync(directory,
    {
      withFileTypes: true
    }).sort((a,
      b) => a.name.localeCompare(b.name)).flatMap(entry => {
        const name = path.join(directory, entry.name);
        if (entry.isDirectory()) return excluded.has(entry.name) ? [] : filesBelow(name);
        return extensions.has(path.extname(name)) &&
          !name.endsWith('.d.ts') &&
          !generated.has(entry.name) ? [name] : [];
      });
}

function syntaxTree(source) {
  // forEachChild omits punctuation/trivia but retains ASI-sensitive expression structure.
  function structure(node) {
    const children = [];
    ts.forEachChild(node, child => { children.push(structure(child)); });
    return [node.kind, ts.isIdentifier(node) || ts.isLiteralExpression(node) ? node.text : null, ...children];
  }
  return JSON.stringify(structure(source));
}

function parse(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) throw new Error(`${file}: syntax errors; formatting refused`);
  return source;
}

function applyEdits(text, edits) {
  for (const edit of edits.sort((a, b) => b.span.start - a.span.start || b.span.length - a.span.length)) {
    text = text.slice(0, edit.span.start) + edit.newText + text.slice(edit.span.start + edit.span.length);
  }
  return text;
}

function format(file, original) {
  const source = parse(file, original);
  const expected = syntaxTree(source);
  const lines = source.getLineStarts();
  const edits = [];
  function visit(node) {
    if (ts.isStringLiteral(node) && original[node.getStart(source)] === '"') {
      const escaped = node.text.replace(/\\/g,
        '\\\\').replace(/'/g,
          '\\\'').replace(/\r/g,
            '\\r').replace(/\n/g,
              '\\n').replace(/\u2028/g,
                '\\u2028').replace(/\u2029/g,
                  '\\u2029');
      edits.push({
        span: {
          start: node.getStart(source),
          length: node.end - node.getStart(source)
        },
        newText: `'${escaped}'`
      });
    }
    if ([ts.SyntaxKind.CommaToken,
    ts.SyntaxKind.SemicolonToken,
    ts.SyntaxKind.OpenBraceToken,
    ts.SyntaxKind.AmpersandAmpersandToken,
    ts.SyntaxKind.BarBarToken,
    ts.SyntaxKind.QuestionQuestionToken].includes(node.kind)) {
      const container = node.parent;
      const shortContainer = [ts.SyntaxKind.ArrayLiteralExpression,
      ts.SyntaxKind.ObjectLiteralExpression,
      ts.SyntaxKind.CallExpression,
      ts.SyntaxKind.NewExpression,
      ts.SyntaxKind.TypeLiteral].includes(container.kind) &&
        container.getWidth(source) <= 100;
      if (shortContainer && node.kind !== ts.SyntaxKind.SemicolonToken) return;
      const line = source.getLineAndCharacterOfPosition(node.end).line;
      const end = lines[line + 1] ?? original.length;
      if (end - lines[line] > 120 &&
        /\S/.test(original.slice(node.end,
          end)) &&
        !/^\s*\/\//.test(original.slice(node.end,
          end))) {
        edits.push({ span: { start: node.end, length: 0 }, newText: '\n' });
      }
    }
    for (const child of node.getChildren(source)) visit(child);
  }
  visit(source);
  let text = applyEdits(original, edits);
  const intermediate = parse(file, text);
  text = applyEdits(text,
    ts.formatting.formatDocument(intermediate,
      ts.formatting.getFormatContext(options,
        {
          getNewLine: () => '\n'
        })));
  text = text.replace(/[ \t]+$/gm, '').replace(/\s*$/, '\n');
  if (syntaxTree(parse(file, text)) !== expected) throw new Error(`${file}: syntax tree changed; formatting refused`);
  return text;
}

const files = roots.flatMap(directory => filesBelow(path.join(projectRoot,
  directory))).filter(file => !file.endsWith('.css'));
const protectedFiles = sourceProbeInputs(ts, projectRoot, files);
if (process.argv.includes('--list-protected')) { console.log(JSON.stringify([...protectedFiles])); process.exit(0); }
let changed = 0;
let checked = 0;
for (const file of files) {
  if (protectedFiles.has(file)) continue;
  // CSS is governed by EditorConfig; TypeScript's formatter cannot parse CSS.
  if (file.endsWith('.css')) continue;
  const original = fs.readFileSync(file, 'utf8');
  let formatted = original;
  for (let pass = 0; pass < 8; pass++) {
    const next = format(file, formatted);
    if (next === formatted) break;
    if (pass === 7) throw new Error(`${file}: formatting did not converge`);
    formatted = next;
  }
  checked++;
  if (original !== formatted) {
    changed++;
    if (write) fs.writeFileSync(file, formatted);
  }
}
console.log(`${checked} files checked; ${changed} ${write ? 'formatted' : 'need formatting'}; ${protectedFiles.size} source-probe inputs preserved; syntax trees preserved.`);
if (!write && changed) process.exitCode = 1;
