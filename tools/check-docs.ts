import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

/** Usage: bun tools/check-docs.ts [root]. */
const ROOT = resolve(process.argv[2] ?? join(import.meta.dirname, '..'));
const DESIGN = 'docs/design.md';
const TESTS = 'docs/design/tests.md';
const DOCS = [DESIGN, 'docs/design/api.md', 'docs/design/flows.md', 'docs/design/decisions.md', TESTS, 'CLAUDE.md'];
const CODE_ROOTS = ['packages', 'apps', 'tools'];
const FIXTURES = new Set(['tools/check-tools.ts']);

const EXTERNAL = new Set([
  'AbortSignal', 'AsyncIterable', 'BYOK', 'COMMIT', 'CSS', 'DELETE', 'FileSystemFileHandle', 'GET', 'HttpOnly', 'IndexedDB', 'JSON', 'JWT', 'LIKE', 'MCP', 'NDJSON', 'NFC', 'NULL',
  'OAuth', 'Origin', 'PDF', 'PKCE', 'POST', 'PUT', 'PoC', 'Promise', 'Range', 'Request', 'Response', 'ROLLBACK', 'SameSite', 'Secure', 'SIGTERM',
  'SQL', 'SQLite', 'SSE', 'SUM', 'UPDATE', 'URL', 'UTC', 'UUIDv7', 'WAL', 'bun', 'chrome', 'setAccessLevel',
  'PDFViewer', 'PDFLinkService', 'PDFFindController', 'PDFDocumentProxy',
  'await', 'import', 'readonly', 'switch',
  'alarms', 'identity', 'sidePanel', 'storage', 'tabs', 'unlimitedStorage', 'sub', 'typ', 'user_version',
]);
const FILE_NAME = /\.(?:md|tsx?|mjs|json|txt|tsv|sqlite|sh|toml|ya?ml)$/;

type Problem = { file: string; line: number; message: string };
const problems: Problem[] = [];
const report = (file: string, line: number, message: string) => problems.push({ file, line, message });

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

function exportsOf(path: string, source: string): Set<string> {
  const names = new Set<string>();
  const bind = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) names.add(name.text);
    else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bind(element.name);
  };
  for (const statement of ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false).statements) {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (clause && ts.isNamedExports(clause)) for (const element of clause.elements) names.add(element.name.text);
      else if (clause) names.add(clause.name.text);
    } else if (ts.isExportAssignment(statement)) {
      names.add('default');
    } else if (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) bind(declaration.name);
      else {
        const name = (statement as ts.Statement & { name?: ts.Node }).name;
        if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name))) names.add(name.text);
      }
    }
  }
  return names;
}

function wordsOf(path: string, source: string, into: Set<string>): void {
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) into.add(node.text);
    else if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      for (const match of node.text.matchAll(/[A-Za-z_$][\w$]*/g)) into.add(match[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false));
}

const exportsByFile = new Map<string, Set<string>>();
const exported = new Set<string>();
const words = new Set<string>();
for (const path of CODE_ROOTS.flatMap((dir) => walk(join(ROOT, dir)))) {
  if (FIXTURES.has(relative(ROOT, path))) continue;
  const source = readFileSync(path, 'utf8');
  const names = exportsOf(path, source);
  exportsByFile.set(relative(ROOT, path), names);
  for (const name of names) exported.add(name);
  wordsOf(path, source, words);
}

function linesOutsideFences(text: string): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  let fenced = false;
  text.split('\n').forEach((raw, index) => {
    if (raw.trimStart().startsWith('```')) fenced = !fenced;
    else if (!fenced) out.push({ line: index + 1, text: raw });
  });
  return out;
}

const backticked = (text: string): string[] => [...text.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]!.trim());

function symbolPath(span: string): string[] | null {
  const bare = span.replace(/\(.*\)$/, '');
  return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(bare) && !FILE_NAME.test(bare) ? bare.split('.') : null;
}

const read = (doc: string): string => (existsSync(join(ROOT, doc)) ? readFileSync(join(ROOT, doc), 'utf8') : '');
const design = read(DESIGN);

const headings = new Set([...design.matchAll(/^#{2,3} (\d+(?:\.\d+)?)[. ]/gm)].map((match) => match[1]!));
const tests = new Set([...read(TESTS).matchAll(/\*\*Test (\d+)\.\*\*/g)].map((match) => match[1]!));

for (const doc of DOCS) {
  const path = join(ROOT, doc);
  if (!existsSync(path)) { report(doc, 0, 'file is missing'); continue; }
  for (const row of linesOutsideFences(readFileSync(path, 'utf8'))) {
    for (const match of row.text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1]!.split('#')[0]!;
      if (!target || /^[a-z]+:/i.test(target)) continue;
      if (!existsSync(resolve(dirname(path), target))) report(doc, row.line, `link target "${target}" does not exist`);
    }
    for (const match of row.text.matchAll(/\b[Ss]ection (\d+(?:\.\d+)?)/g)) {
      if (!headings.has(match[1]!)) report(doc, row.line, `"section ${match[1]}" has no heading in ${DESIGN}`);
    }
    for (const match of row.text.matchAll(/\b[Tt]est (\d+)\b/g)) {
      if (!tests.has(match[1]!)) report(doc, row.line, `"test ${match[1]}" is not defined in ${TESTS}`);
    }
    for (const span of backticked(row.text)) {
      const names = symbolPath(span);
      if (!names || EXTERNAL.has(names[0]!)) continue;
      names.forEach((name, index) => {
        if (EXTERNAL.has(name)) return;
        const mustBeExported = names.length === 1 && /^[A-Z]/.test(name) && /[a-z]/.test(name);
        if (mustBeExported ? !exported.has(name) : !words.has(name)) {
          const detail = index > 0 ? ` (in \`${span}\`)` : '';
          report(doc, row.line, `"${name}"${detail} is not in the code. The docs name only what the code has. A name of the platform goes in EXTERNAL in tools/check-docs.ts`);
        }
      });
    }
  }
}

for (const row of linesOutsideFences(design)) {
  const cells = row.text.split('|').map((cell) => cell.trim());
  if (cells.length < 4) continue;
  const files = [...cells[2]!.matchAll(/\]\(([^)\s]+\.ts)\)/g)].map((match) => relative(ROOT, resolve(dirname(join(ROOT, DESIGN)), match[1]!)));
  if (files.length === 0) continue;
  for (const span of backticked(cells[1]!)) {
    const name = symbolPath(span)?.[0];
    if (!name) continue;
    if (!files.some((file) => exportsByFile.get(file)?.has(name))) report(DESIGN, row.line, `"${name}" is not exported by ${files.join(' or ')}`);
  }
}

const packageDirs = new Map<string, string>();
for (const group of ['packages', 'apps']) {
  if (!existsSync(join(ROOT, group))) continue;
  for (const name of readdirSync(join(ROOT, group))) {
    if (existsSync(join(ROOT, group, name, 'package.json'))) packageDirs.set(group === 'apps' ? `apps/${name}` : `@meng/${name}`, join(group, name));
  }
}
const shortNames = [...packageDirs.keys()].filter((key) => key.startsWith('@meng/')).map((key) => key.slice('@meng/'.length)).sort((a, b) => b.length - a.length);
const described = new Set<string>();
for (const row of linesOutsideFences(design)) {
  const cells = row.text.split('|').map((cell) => cell.trim());
  if (cells.length < 5) continue;
  const key = backticked(cells[1]!)[0];
  const dir = key ? packageDirs.get(key) : undefined;
  if (!key || !dir || described.has(key)) continue;
  described.add(key);
  let cell = cells[3]!;
  const documented = new Set<string>();
  for (const name of shortNames) {
    const pattern = new RegExp(`(^|[^\\w-])${name}(?![\\w-])`);
    if (pattern.test(cell)) { documented.add(name); cell = cell.replace(new RegExp(pattern, 'g'), '$1'); }
  }
  const manifest = JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
  const actual = new Set(Object.keys(manifest.dependencies ?? {}).filter((dep) => dep.startsWith('@meng/')).map((dep) => dep.slice('@meng/'.length)));
  const missing = [...actual].filter((dep) => !documented.has(dep));
  const extra = [...documented].filter((dep) => !actual.has(dep));
  if (missing.length > 0) report(DESIGN, row.line, `${key} depends on ${missing.join(', ')} in package.json, but the table does not list it`);
  if (extra.length > 0) report(DESIGN, row.line, `the table says ${key} imports ${extra.join(', ')}, but package.json does not declare it`);
}
for (const key of packageDirs.keys()) {
  if (!described.has(key)) report(DESIGN, 0, `${key} has no row in the package table`);
}

for (const problem of problems) console.error(`${problem.file}:${problem.line}  ${problem.message}`);
console.log(problems.length === 0 ? `check-docs: ${DOCS.length} documents agree with the code` : `check-docs: ${problems.length} problem(s)`);
process.exit(problems.length === 0 ? 0 : 1);
