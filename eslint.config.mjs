import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import globals from 'globals';
import boundaries from 'eslint-plugin-boundaries';
import tseslint from 'typescript-eslint';
import { dashboardImportBlocks, dashboardRuleBlocks } from './eslint/eslint.dashboard-rules.mjs';
import { DATE_SYNTAX, DOOR_METHOD, GIT_PROCESS, RUN_STATE_WRITE, specRuleBlocks } from './eslint/eslint.spec-rules.mjs';
import { doorRuleBlocks } from './eslint/eslint.door-blocks.mjs';
import { stepRuleBlocks } from './eslint/eslint.step-rules.mjs';
import { mainThreadPlugin, SYNC_DIRECTORY_ALLOWLIST } from './eslint/eslint.main-thread-rules.mjs';
import { runWritePlugin } from './eslint/eslint.run-write-rules.mjs';
import { repeatingTimerPlugin, REPEATING_TIMER_ALLOWLIST } from './eslint/eslint.timer-rules.mjs';

const sourceFiles = ['**/*.{js,mjs,ts,tsx}'];
const serverLayers = [
  'core',
  'contract',
  'config',
  'live',
  'history',
  'naming',
  'git',
  'integrations',
  'sandbox',
  'agent',
  'agent-result',
  'environment',
  'steps',
  'pipeline',
  'eta',
  'api',
  'auth',
  'readiness',
];
const layerImports = {
  core: [],
  contract: [],
  eta: [],
  auth: ['core', 'config', 'contract', 'history', 'live', 'integrations', 'sandbox', 'agent'],
  readiness: ['core', 'config', 'contract', 'history', 'live', 'integrations', 'sandbox', 'pipeline', 'auth'],
  config: ['core', 'integrations'],
  live: ['core'],
  history: ['core', 'config', 'live'],
  git: ['core', 'config', 'integrations'],
  // The naming module reads the manifest and the shape of a change, which sit above the git layer it lives in.
  naming: ['core', 'config', 'git', 'integrations', 'environment', 'agent-result'],
  integrations: ['core', 'config', 'history'],
  sandbox: ['core', 'config', 'git', 'integrations'],
  agent: ['core', 'config', 'history', 'integrations', 'sandbox', 'live'],
  'agent-result': ['core', 'contract', 'config', 'agent'],
  environment: ['core', 'config', 'git', 'history', 'integrations', 'sandbox', 'live'],
  steps: [
    'core',
    'config',
    'git',
    'naming',
    'history',
    'integrations',
    'sandbox',
    'agent',
    'agent-result',
    'environment',
    'live',
    'auth',
  ],
  pipeline: [
    'core',
    'eta',
    'config',
    'git',
    'naming',
    'history',
    'sandbox',
    'agent',
    'agent-result',
    'steps',
    'live',
    'auth',
  ],
  api: [
    'core',
    'contract',
    'config',
    'live',
    'history',
    'git',
    'naming',
    'integrations',
    'sandbox',
    'agent',
    'agent-result',
    'environment',
    'steps',
    'pipeline',
    'eta',
    'auth',
    'readiness',
  ],
};

// Test code is the files the package builds leave out: tsconfig.json and tsconfig.build.json exclude the same list.
const TEST_FILES = [
  '**/*.{test,spec}.{ts,tsx,js,mjs}',
  '**/*.spec-helpers.ts',
  'dashboard/test/**',
  'dashboard/vitest.{config,setup}.ts',
  'server/src/testing/**',
  'server/test/**',
  'server/jest.{config,setup}.js',
];
const TEST_LIBRARIES = ['vitest', 'jest', '@jest/globals', '@testing-library/*', '@nestjs/testing'];

export default tseslint.config(
  {
    ignores: ['**/dist', '**/.next', '**/node_modules', 'data', 'worktrees', 'docs'],
  },
  {
    files: sourceFiles,
    extends: [js.configs.recommended, tseslint.configs.recommended],
    rules: {
      eqeqeq: 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      'no-console': 'error',
    },
  },
  {
    // Its own rule key, so a per-folder block that sets no-restricted-syntax cannot replace it.
    files: ['server/src/**/*.ts'],
    ignores: [...TEST_FILES, ...Object.keys(SYNC_DIRECTORY_ALLOWLIST)],
    plugins: { 'main-thread': mainThreadPlugin },
    rules: { 'main-thread/no-sync-directory-work': 'error' },
  },
  {
    // No allowlist: a file that does sync directory work may not start a process synchronously either.
    files: ['server/src/**/*.ts'],
    ignores: TEST_FILES,
    plugins: { 'main-thread': mainThreadPlugin },
    rules: { 'main-thread/no-sync-child-process': 'error' },
  },
  {
    // Its own rule key, so a per-folder block that sets no-restricted-syntax cannot replace it.
    files: ['server/src/**/*.ts'],
    ignores: [...TEST_FILES, ...Object.keys(REPEATING_TIMER_ALLOWLIST)],
    plugins: { 'repeating-timer': repeatingTimerPlugin },
    rules: { 'repeating-timer/no-repeating-timer': 'error' },
  },
  {
    // Its own rule key, so a per-folder block that sets no-restricted-syntax cannot replace it.
    files: ['server/src/**/*.ts'],
    ignores: ['**/*.spec.ts', '**/*.spec-helpers.ts', 'server/src/history/**'],
    plugins: { 'run-write': runWritePlugin },
    rules: { 'run-write/no-run-write': 'error' },
  },
  ...doorRuleBlocks,
  {
    // The typescript-eslint rule, because a later block that sets the core no-restricted-imports would replace these options.
    files: sourceFiles,
    ignores: TEST_FILES,
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: TEST_LIBRARIES,
              message:
                'Only test code imports a test library: name the file *.spec.ts, *.test.ts, *.spec-helpers.ts, or put it in test/.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['server/**', 'scripts/**'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['server/src/**/*.ts'],
    plugins: { boundaries },
    settings: {
      'import/resolver': { node: { extensions: ['.js', '.ts', '.tsx'] } },
      'boundaries/elements': serverLayers.map((type) => ({
        type,
        pattern: type === 'naming' ? 'server/src/git/naming/**' : `server/src/${type}/**`,
        mode: 'folder',
      })),
      'boundaries/ignore': [
        '**/*.spec.ts',
        '**/*.spec-helpers.ts',
        'server/src/api-main.ts',
        'server/src/**/*.module.ts',
        'server/src/server-close.ts',
        'server/src/testing/**',
      ],
    },
    rules: {
      'boundaries/no-unknown-files': 'error',
      'boundaries/element-types': [
        'error',
        {
          default: 'disallow',
          rules: Object.entries(layerImports).map(([from, allow]) => ({ from, allow: [...allow, from, 'contract'] })),
        },
      ],
    },
  },
  {
    files: ['server/src/config/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex:
                '^(?!.*integrations/(agent-runtime/agent-runtime[.]registry|code-host/adapters|issue-tracker/issue-tracker[.]registry|requirements-source/requirements-source[.]registry)$).*integrations/',
              message: 'Config may import only registries that list allowed names.',
            },
          ],
        },
      ],
    },
  },
  {
    // The contract is compiled by the dashboard too, so it may import only its own files.
    files: ['server/src/contract/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { regex: '^(?!\\./)', message: 'server/src/contract may import only its own files through ./ paths.' },
          ],
        },
      ],
    },
  },
  {
    // A file in a contract subfolder reaches a sibling file of its own folder, or another file or subfolder of the contract as ../<name> (../../<name> from a folder inside a subfolder).
    files: ['server/src/contract/*/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\./|(\\.\\./)+[^./]+(/|$))',
              message: 'server/src/contract may import only its own files through ./ paths.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['server/src/api-main.ts', 'scripts/**'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['server/src/**/*.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'process.stderr', property: 'write', message: 'Log through a Nest Logger instead.' },
        { object: 'process.stdout', property: 'write', message: 'Log through a Nest Logger instead.' },
        { object: 'process', property: 'env', message: 'Read config through AppConfig, or rawEnv() outside Nest.' },
        { object: 'Date', property: 'now', message: 'Read time through Clock.' },
      ],
      'no-restricted-syntax': ['error', DATE_SYNTAX, RUN_STATE_WRITE, GIT_PROCESS, DOOR_METHOD],
    },
  },
  {
    // The register of background work, which defines the settled() that the door rule tells everyone else to call. The other selectors are repeated.
    files: ['server/src/core/runtime/background-work.ts'],
    rules: { 'no-restricted-syntax': ['error', DATE_SYNTAX, RUN_STATE_WRITE, GIT_PROCESS] },
  },
  {
    // The git runners: the one place that starts git on a checkout. The other selectors are repeated.
    files: ['server/src/git/git.ts', 'server/src/git/worktree-tree.ts', 'server/src/sandbox/mounts/project-git.ts'],
    rules: { 'no-restricted-syntax': ['error', DATE_SYNTAX, RUN_STATE_WRITE, DOOR_METHOD] },
  },
  ...stepRuleBlocks,
  {
    // Bootstrap and prompt output is written directly, as the no-console exceptions are.
    // The stdout and stderr entries are off here, but the env and clock checks stay on.
    files: ['server/src/api-main.ts', 'server/src/integrations/linked-pages/paste-page.reader.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'process', property: 'env', message: 'Read config through AppConfig, or rawEnv() outside Nest.' },
        { object: 'Date', property: 'now', message: 'Read time through Clock.' },
      ],
    },
  },
  {
    // The config layer, the clock itself, the entry points, and specs read the raw env and the clock directly.
    files: [
      'server/src/config/**',
      'server/src/core/clock.ts',
      'server/src/api-main.ts',
      '**/*.spec.ts',
      '**/*.spec-helpers.ts',
    ],
    rules: { 'no-restricted-properties': 'off', 'no-restricted-syntax': 'off' },
  },
  {
    // The git rule stays on where the clock and env rules are off.
    files: ['server/src/config/**', 'server/src/core/clock.ts', 'server/src/api-main.ts'],
    ignores: ['**/*.spec.ts', '**/*.spec-helpers.ts'],
    rules: { 'no-restricted-syntax': ['error', GIT_PROCESS, DOOR_METHOD] },
  },
  {
    // The one module that writes the state of a run. The clock rule stays on for it.
    files: ['server/src/history/run-state.ts'],
    rules: { 'no-restricted-syntax': ['error', DATE_SYNTAX, GIT_PROCESS, DOOR_METHOD] },
  },
  ...dashboardRuleBlocks,
  // After the blocks that turn the rule off or set it for the same files: the last block wins.
  ...specRuleBlocks,
  ...dashboardImportBlocks,
  {
    // The loader finds the adapters by folder, so it requires them by path, not by a static import.
    files: ['server/src/integrations/adapter-folders.ts'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // Next.js writes this file, and its reference line is not ours to change.
    files: ['dashboard/next-env.d.ts'],
    rules: { '@typescript-eslint/triple-slash-reference': 'off' },
  },
  prettier,
);
