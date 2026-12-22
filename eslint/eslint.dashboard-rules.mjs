import nextPlugin from '@next/eslint-plugin-next';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments';
import reactHooks from 'eslint-plugin-react-hooks';
import boundaries from 'eslint-plugin-boundaries';
import globals from 'globals';
import { KEY_ID_SYNTAX, SOCKET_SYNTAX } from './eslint.spec-rules.mjs';
import { browserSettledPlugin } from './eslint.browser-test-rules.mjs';

const dashboardFiles = ['dashboard/**/*.{js,mjs,ts,tsx}'];

// The blocks before the spec blocks: the spec blocks turn some of these rules off or set them again for test files.
export const dashboardRuleBlocks = [
  {
    files: dashboardFiles,
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: { '@next/next': nextPlugin, 'react-hooks': reactHooks },
    settings: { next: { rootDir: 'dashboard/' } },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
    },
  },
  {
    files: dashboardFiles,
    rules: {
      'no-restricted-globals': ['error', { name: 'fetch', message: 'Call the API through lib/api.' }],
    },
  },
  {
    files: ['dashboard/lib/api.ts', 'dashboard/middleware.ts'],
    rules: { 'no-restricted-globals': 'off' },
  },
  {
    files: dashboardFiles,
    rules: {
      'no-restricted-syntax': ['error', SOCKET_SYNTAX],
    },
  },
  {
    // A synthetic visit has the id -1, so a key built from an id repeats. Use the visit's `key`.
    // The socket selector is repeated: a later block replaces the options.
    files: ['dashboard/features/run/**/*.tsx'],
    rules: {
      'no-restricted-syntax': ['error', SOCKET_SYNTAX, KEY_ID_SYNTAX],
    },
  },
  {
    // A card sets no size, padding, border or radius, and no number: they belong to Bubble and transcript/tokens.ts.
    // The socket selector is repeated: a later block replaces the options.
    files: ['dashboard/features/run/transcript/cards/*-card.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        SOCKET_SYNTAX,
        KEY_ID_SYNTAX,
        {
          selector:
            "JSXAttribute[name.name='sx'] Property[key.name=/^(width|maxWidth|minWidth|p|px|py|border|borderRadius)$/]",
          message: 'A card sets no width, padding, border or radius in sx: they belong to Bubble.',
        },
        {
          selector: "JSXAttribute[name.name='sx'] Property > Literal[raw=/^-?[0-9]/]",
          message: 'A card has no number in sx: take it from transcript/tokens.ts.',
        },
      ],
    },
  },
  {
    files: ['dashboard/features/shell/use-live-bridge.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    // A browser test measures a page only after settledPage has settled it.
    files: ['**/*.browser.test.ts'],
    plugins: { browserSettled: browserSettledPlugin },
    rules: { 'browserSettled/measure-after-settled': 'error' },
  },
];

// The blocks after the spec blocks.
export const dashboardImportBlocks = [
  {
    files: ['dashboard/features/**/*.{js,mjs,ts,tsx}'],
    plugins: { boundaries },
    settings: {
      'import/resolver': { node: { extensions: ['.js', '.ts', '.tsx'] } },
      'boundaries/elements': [
        ...['shell', 'runs', 'run', 'stats', 'backlogs', 'overview'].map((feature) => ({
          type: feature,
          pattern: `dashboard/features/${feature}/**`,
          mode: 'folder',
        })),
        { type: 'dashboard-lib', pattern: 'dashboard/lib/**', mode: 'folder' },
        { type: 'dashboard-ui', pattern: 'dashboard/components/{ui,composer}/**', mode: 'folder' },
        { type: 'contract', pattern: 'server/src/contract/**', mode: 'folder' },
      ],
      'boundaries/ignore': ['dashboard/features/**/*.test.*'],
    },
    rules: {
      'boundaries/element-types': [
        'error',
        {
          default: 'disallow',
          rules: [
            {
              from: ['shell', 'runs', 'run', 'backlogs'],
              allow: ['shell', 'runs', 'run', 'stats', 'dashboard-lib', 'dashboard-ui', 'contract'],
            },
            {
              from: ['overview', 'stats'],
              allow: ['shell', 'run', 'stats', 'backlogs', 'dashboard-lib', 'dashboard-ui', 'contract'],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['dashboard/features/**/*.{js,mjs,ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(\\.\\.?/)+(?:features/)?(shell|runs|run|stats|backlogs|overview)/',
              message: 'Import another feature through its index.ts.',
            },
            {
              regex: '^(\\.\\.?/)+(?!.*components/(?:ui|composer|images)/).*components/',
              message:
                'Features may import shared UI only from components/ui, components/composer and components/images.',
            },
            {
              regex: '^(\\.\\.?/)+(app|hooks)/',
              message: 'Features may not import app routes or legacy hooks.',
            },
          ],
        },
      ],
    },
  },
  {
    ...jsxA11y.flatConfigs.recommended,
    files: dashboardFiles,
  },
  {
    // The rule checks DOM elements only: a component (MUI's TextField or Button) takes autoFocus as a prop the caller sets.
    files: dashboardFiles,
    rules: { 'jsx-a11y/no-autofocus': ['error', { ignoreNonDOM: true }] },
  },
  {
    // A comment never turns off a jsx-a11y rule: the code is fixed instead.
    files: dashboardFiles,
    plugins: { '@eslint-community/eslint-comments': eslintComments },
    rules: { '@eslint-community/eslint-comments/no-restricted-disable': ['error', 'jsx-a11y/*'] },
  },
];
