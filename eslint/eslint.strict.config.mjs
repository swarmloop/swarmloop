import baseConfig from '../eslint.config.mjs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import tseslint from 'typescript-eslint';
import { complexityPlugin } from './eslint.complexity-baseline.mjs';

const root = resolve(import.meta.dirname, '..');
const typedFiles = ['**/*.{ts,tsx}'];
const testFiles = ['**/*.spec.ts', '**/*.spec-helpers.ts', '**/*.test.ts', '**/*.test.tsx'];
// dashboard/tsconfig.json excludes these test and config files. dashboard/tsconfig.test.json includes them.
const dashboardTestFiles = ['dashboard/**/*.test.{ts,tsx}', 'dashboard/vitest.*.ts', 'dashboard/test/**'];
const baseline = JSON.parse(readFileSync(new URL('../scripts/complexity-baseline.json', import.meta.url), 'utf8'));
const complexityOptions = { max: 20, baseline };
const maxLines = (max) => ['error', { max, skipBlankLines: true, skipComments: true }];
const typedRules = {
  '@typescript-eslint/no-floating-promises': 'error',
  '@typescript-eslint/no-misused-promises': 'error',
  '@typescript-eslint/await-thenable': 'error',
  '@typescript-eslint/switch-exhaustiveness-check': 'error',
  '@typescript-eslint/consistent-type-imports': 'error',
  '@typescript-eslint/explicit-module-boundary-types': 'error',
  '@typescript-eslint/no-explicit-any': 'error',
  'max-lines': maxLines(400),
  'local/complexity': ['error', complexityOptions],
  'local/complexity-baseline-leave': ['warn', complexityOptions],
};

export default tseslint.config(
  ...baseConfig,
  { plugins: { local: complexityPlugin } },
  {
    files: typedFiles,
    ignores: dashboardTestFiles,
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['server/test/e2e/*.ts'] },
        tsconfigRootDir: root,
      },
    },
    rules: typedRules,
  },
  {
    files: dashboardTestFiles,
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { project: './dashboard/tsconfig.test.json', tsconfigRootDir: root },
    },
    rules: typedRules,
  },
  {
    files: testFiles,
    rules: {
      '@typescript-eslint/no-floating-promises': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      'local/complexity': 'off',
      'local/complexity-baseline-leave': 'off',
    },
  },
  {
    files: testFiles,
    rules: { 'max-lines': maxLines(800) },
  },
  {
    files: ['server/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ExportDefaultDeclaration',
          message: 'Use a named export instead of export default.',
        },
      ],
    },
  },
  {
    // The loaders find the adapters by folder, so they require them by path (the base config says the same).
    files: [
      'server/src/integrations/code-host/adapters.ts',
      'server/src/integrations/issue-tracker/issue-tracker.registry.ts',
    ],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // Next.js writes this file, and its reference line is not ours to change (the base config says the same).
    files: ['dashboard/next-env.d.ts'],
    rules: { '@typescript-eslint/triple-slash-reference': 'off' },
  },
);
