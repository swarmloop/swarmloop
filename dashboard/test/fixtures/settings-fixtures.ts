import type { TokensView } from '@contract/people/people';
import type { SettingsView } from '@contract/views/settings';

const roles = { plan: ['claude:opus'], implement: ['claude:sonnet'], review: ['claude:sonnet'] };
export const settingsView = (settings: SettingsView['settings'] = {}): SettingsView => ({
  settings,
  defaults: {
    agents: { main: roles, subtask: roles, backlog: { plan: ['claude:opus:high'] } },
    levels: {
      main: { plan: 'high', implement: 'high', review: 'high' },
      subtask: { plan: 'medium', implement: 'medium', review: 'medium' },
      backlog: { plan: 'xhigh' },
    },
  },
  runtimes: [
    { runtime: 'claude', models: ['opus', 'sonnet'], efforts: { opus: ['low', 'high'], sonnet: [] } },
    { runtime: 'codex', models: ['gpt', 'gpt-priced'], efforts: {} },
  ],
  paidUse: [{ runtime: 'claude', label: 'Claude', readsPaidUse: true }],
  modelsLimited: false,
  retention: { days: 7, canChange: true },
  server: [
    { name: 'MAX_RUN_USD', group: 'Limits.', secret: false, source: 'default', value: '5' },
    { name: 'SWARMLOOP_SECRET', group: 'Authentication.', secret: true, source: 'default', value: 'set' },
  ],
});

/** The person's two API tokens, as the API tokens picture shows them. */
export const tokensView = (): TokensView => ({
  tokens: [
    {
      id: 1,
      name: 'nightly-report-script',
      createdAt: '2026-01-01T10:00:00.000Z',
      lastUsedAt: '2026-01-02T09:12:00.000Z',
      expiresAt: '2026-01-31T10:00:00.000Z',
    },
    { id: 2, name: 'laptop', createdAt: '2026-01-01T11:30:00.000Z', lastUsedAt: null, expiresAt: null },
  ],
});
