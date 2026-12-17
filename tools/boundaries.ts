import { dirname, relative, resolve, sep } from 'node:path';
import type { ESLint, Linter, Rule } from 'eslint';

const ROOT = resolve(import.meta.dirname, '..');

type Scope = { name: string; why: string; files: string[]; ignores?: string[] };
export type Edge = Scope & (
  | { forbidden: string[]; allowTypeImports?: boolean }
  | { inside: string; also?: string[] }
  | { literalOnly: true }
  | { typesOnly: true }
);

export const EDGES: readonly Edge[] = [
  {
    name: 'server-only-core',
    why: 'vault write rules, billing and SQL run only on the server; code that ships to a browser must not import them',
    files: ['packages/client/**', 'packages/store-idb/**', 'packages/ui/**', 'apps/extension/**', 'apps/web/**'],
    forbidden: ['@meng/core', '@meng/store-sqlite'],
  },
  {
    name: 'wire-only-in-client-and-server',
    why: 'only @meng/client and apps/server may know the JSON shape on the wire',
    files: ['**/*.{ts,tsx,mts,cts}'],
    ignores: ['packages/wire/**', 'packages/client/**', 'apps/server/**'],
    forbidden: ['@meng/wire'],
  },
  {
    name: 'no-client-values-in-content',
    why: 'apps/extension content scripts may import only types from @meng/client; they make no network calls and open no store',
    files: ['apps/extension/src/content/**'],
    forbidden: ['@meng/client', '@meng/store-idb', '@meng/providers'],
    allowTypeImports: true,
  },
  {
    name: 'content-imports-stay-in-content',
    why: 'a content script reaches the rest of the extension only through protocol.ts, so no file outside its directory can hand it a value of @meng/client',
    files: ['apps/extension/src/content/**'],
    inside: 'apps/extension/src/content',
    also: ['apps/extension/src/protocol.ts'],
  },
  {
    name: 'protocol-carries-only-types',
    why: 'content scripts may import protocol.ts, so a value that protocol.ts imports or re-exports would reach them',
    files: ['apps/extension/src/protocol.ts'],
    typesOnly: true,
  },
  {
    name: 'no-sqlite-outside-store-sqlite',
    why: 'only packages/store-sqlite may see bun:sqlite or node:sqlite',
    files: ['**/*.{ts,tsx,mts,cts}'],
    ignores: ['packages/store-sqlite/**'],
    forbidden: ['bun:sqlite', 'node:sqlite'],
  },
  {
    name: 'web-has-no-device-store',
    why: 'apps/web has no local store; it reads and writes through createWebMeng over HTTP',
    files: ['apps/web/**'],
    forbidden: ['@meng/store-idb', '@meng/client/extension'],
  },
  {
    name: 'extension-uses-the-extension-client',
    why: 'apps/extension builds its client with createMeng; the HTTP-only client is for the web app',
    files: ['apps/extension/**'],
    forbidden: ['@meng/client/web'],
  },
  {
    name: 'no-scheduler-in-core-or-server',
    why: 'review schedules are computed only on the client (a hard constraint of the product brief); this edge waits for the day @meng/scheduler exists',
    files: ['packages/core/**', 'apps/server/**'],
    forbidden: ['@meng/scheduler'],
  },
  {
    name: 'imports-stay-in-their-package',
    why: 'a package reaches another package only by its name, never by a relative path; a path import skips package.json and every edge above',
    files: ['packages/**', 'apps/**'],
    inside: 'package',
  },
  {
    name: 'module-names-are-literals',
    why: 'a computed import(), process.getBuiltinModule and createRequire load a module whose name the edges above cannot read',
    files: ['**/*.{ts,tsx,mts,cts}'],
    literalOnly: true,
  },
];

/** ESTree's own types do not know `importKind`. */
type Loose = {
  type: string;
  source?: { type: string; value?: unknown } | null;
  importKind?: string;
  exportKind?: string;
  specifiers?: Array<{ type: string; importKind?: string; exportKind?: string }>;
  argument?: { value?: unknown; literal?: { value?: unknown } };
  moduleReference?: { type: string; expression?: { value?: unknown } };
};
const loose = (node: Rule.Node): Loose => node as unknown as Loose;

const packageRootOf = (file: string): string | null => {
  const [group, name] = relative(ROOT, file).split(sep);
  return (group === 'packages' || group === 'apps') && name ? resolve(ROOT, group, name) : null;
};
const isInside = (target: string, dir: string): boolean => target === dir || target.startsWith(dir + sep);
const typeOnly = ({ type, importKind, exportKind, specifiers }: Loose): boolean =>
  importKind === 'type' || exportKind === 'type'
  || (type === 'ImportDeclaration' && !!specifiers?.length && specifiers.every((s) => s.type === 'ImportSpecifier' && s.importKind === 'type'))
  || (type === 'ExportNamedDeclaration' && !!specifiers?.length && specifiers.every((s) => s.exportKind === 'type'));
const literal = ({ source }: Loose): unknown => (source?.type === 'Literal' ? source.value : undefined);
/** `import(chrome.runtime.getURL('layers.js'))`: the content script loading, by a fixed name, a file the extension's build makes from a source the lint already reads. */
const builtFile = ({ source }: Loose): boolean => {
  const call = source as unknown as { type: string; callee?: { type: string; object?: { type: string; object?: { name?: string }; property?: { name?: string } }; property?: { name?: string } }; arguments?: Array<{ type: string; value?: unknown }> } | null | undefined;
  return call?.type === 'CallExpression' && call.callee?.type === 'MemberExpression' && call.callee.property?.name === 'getURL'
    && call.callee.object?.type === 'MemberExpression' && call.callee.object.object?.name === 'chrome' && call.callee.object.property?.name === 'runtime'
    && call.arguments?.length === 1 && call.arguments[0]?.type === 'Literal' && typeof call.arguments[0].value === 'string' && /^[\w-]+\.js$/.test(call.arguments[0].value);
};

const edgeRule: Rule.RuleModule = {
  meta: { type: 'problem', schema: [{ type: 'object' }], messages: { edge: '[{{name}}] {{why}}. See docs/design.md section 2.' } },
  create(context) {
    const edge = context.options[0] as Edge;
    const report = (node: Rule.Node) => context.report({ node, messageId: 'edge', data: { name: edge.name, why: edge.why } });

    const check = (node: Rule.Node, source: unknown, isType: boolean) => {
      if (typeof source !== 'string') return;
      if ('typesOnly' in edge) {
        if (!isType) report(node);
      } else if ('forbidden' in edge) {
        if (isType && edge.allowTypeImports) return;
        if (edge.forbidden.some((m) => source === m || source.startsWith(`${m}/`))) report(node);
      } else if ('inside' in edge) {
        if (!source.startsWith('.') && !source.startsWith('/') && !source.startsWith('file:')) return;
        const root = edge.inside === 'package' ? packageRootOf(context.filename) : resolve(ROOT, edge.inside);
        if (!root) return;
        const target = source.startsWith('file:') ? source : resolve(dirname(context.filename), source);
        if (!isInside(target, root) && !(edge.also ?? []).some((file) => target === resolve(ROOT, file))) report(node);
      } else if (source === 'node:module' || source === 'module') {
        report(node);
      }
    };
    const declaration = (node: Rule.Node) => check(node, literal(loose(node)), typeOnly(loose(node)));

    return {
      ImportDeclaration: declaration,
      ExportNamedDeclaration: declaration,
      ExportAllDeclaration: declaration,
      ImportExpression(node) {
        const source = literal(loose(node));
        if (typeof source === 'string') check(node, source, false);
        else if (builtFile(loose(node))) return;
        else if ('literalOnly' in edge || 'typesOnly' in edge) report(node);
      },
      TSImportEqualsDeclaration(node: Rule.Node) {
        const { moduleReference, importKind } = loose(node);
        if (moduleReference?.type === 'TSExternalModuleReference') check(node, moduleReference.expression?.value, importKind === 'type');
      },
      TSImportType(node: Rule.Node) {
        const { argument } = loose(node);
        check(node, argument?.literal?.value ?? argument?.value, true);
      },
      'MemberExpression[property.name="getBuiltinModule"], MemberExpression[property.value="getBuiltinModule"]'(node: Rule.Node) {
        if ('literalOnly' in edge) report(node);
      },
    };
  },
};

const PLUGIN = 'boundaries';

// Each edge gets its own rule name because flat config replaces, not merges, the options of a rule set twice for one file.
export function boundaryConfigs(edges: readonly Edge[] = EDGES): Linter.Config[] {
  const plugin: ESLint.Plugin = { rules: Object.fromEntries(edges.map((e) => [e.name, edgeRule])) };
  return edges.map((e) => ({
    name: `${PLUGIN}/${e.name}`,
    files: e.files,
    ...(e.ignores ? { ignores: e.ignores } : {}),
    plugins: { [PLUGIN]: plugin },
    rules: { [`${PLUGIN}/${e.name}`]: ['error', e] },
  }));
}
