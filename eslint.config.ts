import type { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { boundaryConfigs } from './tools/boundaries.ts';

const PERMISSIONS = [
  'MemberExpression[computed=false][property.name="permissions"]',
  'MemberExpression[computed=true][property.value="permissions"]',
  'MemberExpression[computed=true][property.type="TemplateLiteral"][property.quasis.0.value.cooked="permissions"]',
  'ObjectPattern > Property[key.name="permissions"]',
  'ObjectPattern > Property[key.value="permissions"]',
].map((selector) => ({ selector, message: 'Only pages/options.tsx may reach the permissions API (Constraint 19). See docs/design/decisions.md.' }));
// `\x2F` is a slash: the selector parser ends a regex at the first `/`.
const OPTIONS_MODULE = String.raw`(^|\x2F)options(\.tsx)?$`;
const OPTIONS_MESSAGE = 'Only the Options page loads pages/options.tsx, so no other page reaches the permissions API through it (Constraint 19).';

const config: Linter.Config[] = [
  { ignores: ['**/node_modules/**', '**/dist/**', '.claude/**', '.dev/**'] },
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: { parser: tseslint.parser },
  },
  ...boundaryConfigs(),
  {
    name: 'permissions-only-in-options',
    files: ['apps/extension/src/**'],
    ignores: ['apps/extension/src/pages/options.tsx'],
    rules: {
      'no-restricted-syntax': ['error', ...PERMISSIONS, { selector: `ImportExpression[source.value=/${OPTIONS_MODULE}/]`, message: OPTIONS_MESSAGE }],
      'no-restricted-imports': ['error', { patterns: [{ regex: OPTIONS_MODULE, message: OPTIONS_MESSAGE }] }],
    },
  },
];

export default config;
