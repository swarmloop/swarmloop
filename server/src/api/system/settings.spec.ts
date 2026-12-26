import 'reflect-metadata';
import { StoredModels } from '../../agent/models/stored-models';
import { RuntimeModelsRepository } from '../../history/catalogs/runtime-models.repository';
import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtemp, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { SwarmloopConfigModule } from '../../config/config.module';
import { DefaultsLayout } from '../../config/defaults/layout';
import { testEnv } from '../../config/env/env.spec-helpers';
import { AppConfig, type SwarmloopEnv } from '../../config/env/env';
import { SettingSources } from '../../config/defaults/setting-sources';
import { SystemClock } from '../../core/clock';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { SettingsBody } from '../../contract/api';
import { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import { SecretBox } from '../../auth/tokens/secret-box';
import { IntegrationSecretRepository } from '../../history/accounts/integration-secret.repository';
import type { PeopleService } from '../../auth/people/people.service';
import { RetentionSetting } from '../../history/accounts/retention-setting';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { fakeConnection } from '../../testing/fakes/fake-connection';
import { seededBoot } from '../runs-boot.spec-helpers';
import { inOperation } from '../../core/runtime/operation';
import { countQueries } from '../../testing/query-count.spec-helpers';
import { SettingsController } from './settings.controller';
import { PROCESS_ENV_NAMES, SERVER_NAMES, SettingsService } from './settings.service';

const KEYS = { ANTHROPIC_API_KEY: 'sk-secret-anthropic', SWARMLOOP_SECRET: 'top-secret-value' };
const MINE: SettingsBody = {
  agents: {
    main: {
      plan: [
        { runtime: 'claude', model: 'opus' },
        { runtime: 'cursor', model: 'grok' },
      ],
    },
  },
};

/** The stored prices of one runtime, as a refresh stores them. */
async function storePrices(
  app: Awaited<ReturnType<typeof seededBoot>>,
  runtime: string,
  models: string[],
): Promise<void> {
  const row = {
    inputPerMillion: 1,
    outputPerMillion: 2,
    cacheReadPerMillion: 0.1,
    cacheWritePerMillion: 1,
    cacheWrite5mPerMillion: null,
    cacheWrite1hPerMillion: null,
  };
  const prices = JSON.stringify(Object.fromEntries(models.map((m) => [m, row])));
  await app.get(RuntimeModelsRepository).saveTry(runtime, { prices, failure: null }, new SystemClock().iso());
}

async function world(extra: Partial<SwarmloopEnv> = {}, sources = new SettingSources({})) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-settings-'));
  const app = await seededBoot(root);
  const env = testEnv({
    SWARMLOOP_ROOT: root,
    ...KEYS,
    CURSOR_API_KEY: 'cur',
    AGENTS_PLAN: 'claude:opus,cursor:grok,codex:gpt',
    SPLIT: 'auto',
    AGENTS_IMPLEMENT: 'cursor:grok',
    AGENTS_REVIEW: 'cursor:grok',
    ...extra,
  });
  const repo = app.get(UserSettingRepository);
  const config = new AppConfig(env);
  const clock = new SystemClock();
  const credentials = new PersonalCredentials(app.get(IntegrationSecretRepository), new SecretBox('k'), clock, config);
  const controller = new SettingsController(
    new SettingsService(
      config,
      repo,
      new StoredModels(app.get(RuntimeModelsRepository), clock),
      credentials,
      sources,
      DefaultsLayout.fromDefaultsFile(),
      app.get(RetentionSetting),
      { isAdmin: async (login: string) => login === 'ada' } as PeopleService,
    ),
  );
  return { app, repo, controller, env, root, credentials };
}

describe('settings', () => {
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => {
    // A price comes from the stored table: reading settings makes no network call.
    fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('offline'));
  });
  afterEach(() => {
    expect(fetchSpy).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it('saves and reads back what a person chose', async () => {
    const { app, repo, controller } = await world();
    try {
      const saved = await controller.save('alice', MINE);
      expect(saved.settings).toEqual(MINE);
      expect((await controller.read('alice')).settings).toEqual(MINE);
      expect(await repo.read('alice')).toEqual(MINE);
      expect((await controller.read('bob')).settings).toEqual({});
    } finally {
      await app.close();
    }
  });

  it('saves whether a person pays past their limit, shows it, and leaves it off for a person who never saved it', async () => {
    const { app, repo, controller } = await world();
    try {
      const saved = await controller.save('alice', { ...MINE, paysPastLimit: true });
      expect(saved.settings).toEqual({ ...MINE, paysPastLimit: true });
      expect(await repo.read('alice')).toEqual({ ...MINE, paysPastLimit: true });
      expect((await controller.read('bob')).settings.paysPastLimit).toBeUndefined();
      expect((await controller.save('alice', MINE)).settings.paysPastLimit).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('shows which runtimes can show their paid use', async () => {
    const { app, controller } = await world();
    try {
      expect((await controller.read('alice')).paidUse).toEqual([
        { runtime: 'cursor', label: expect.any(String), readsPaidUse: false },
        { runtime: 'claude', label: expect.any(String), readsPaidUse: true },
        { runtime: 'codex', label: expect.any(String), readsPaidUse: false },
      ]);
    } finally {
      await app.close();
    }
  });

  it('refuses a runtime that is not connected, with the reason, and stores nothing', async () => {
    const { app, repo, controller } = await world();
    try {
      await controller.save('alice', MINE);
      const body = { agents: { main: { plan: [{ runtime: 'codex', model: 'gpt' }] } } };
      await expect(controller.save('alice', body)).rejects.toThrow(/codex:gpt of plan has no credential: .+/);
      expect(await repo.read('alice')).toEqual(MINE);
    } finally {
      await app.close();
    }
  });

  it('lists and accepts a runtime only the person connected, and refuses it for another person', async () => {
    const { app, repo, controller, credentials } = await world();
    try {
      const codex = fakeConnection({ id: 'codex', fields: ['CODEX_API_KEY'] });
      await credentials.store(codex, 'alice', { CODEX_API_KEY: 'sk-codex-alice-1234' }, null);
      const body = { agents: { main: { plan: [{ runtime: 'codex', model: 'gpt' }] } } };
      expect((await controller.read('alice')).runtimes.map((entry) => entry.runtime)).toContain('codex');
      expect((await controller.read('bob')).runtimes.map((entry) => entry.runtime)).not.toContain('codex');
      expect((await controller.save('alice', body)).settings).toEqual(body);
      await expect(controller.save('bob', body)).rejects.toThrow(
        /codex has no credential for you.*\/connections#codex/,
      );
      expect(await repo.read('bob')).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('reads each fact once with three runtimes connected: no finding and at most 6 statements', async () => {
    const { app, controller, credentials } = await world();
    try {
      const codex = fakeConnection({ id: 'codex', fields: ['CODEX_API_KEY'] });
      await credentials.store(codex, 'alice', { CODEX_API_KEY: 'sk-codex-alice-1234' }, null);
      for (const runtime of ['claude', 'cursor', 'codex']) await storePrices(app, runtime, ['opus']);
      await controller.read('alice');

      const read = await countQueries(app, () =>
        inOperation({ kind: 'request', name: 'GET /settings' }, () => controller.read('alice')),
      );

      expect(read.result.runtimes.map((entry) => entry.runtime)).toEqual(['cursor', 'claude', 'codex']);
      expect(read.statements).toBeLessThanOrEqual(6);
      expect(read.findings).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('refuses an unknown model', async () => {
    const { app, controller } = await world();
    try {
      const body = { agents: { main: { plan: [{ runtime: 'claude', model: 'nope' }] } } };
      await expect(controller.save('alice', body)).rejects.toThrow(/claude:nope.*unknown model/);
    } finally {
      await app.close();
    }
  });

  it('refuses a level the runtime does not declare for the model, naming the agent', async () => {
    const { app, repo, controller } = await world();
    try {
      const body = { agents: { main: { plan: [{ runtime: 'cursor', model: 'grok', effort: 'xhigh' }] } } };
      await expect(controller.save('alice', body)).rejects.toThrow(/plan.*cursor:grok:xhigh/);
      expect(await repo.read('alice')).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('lists the levels per model and stores a level the runtime declares', async () => {
    const { app, controller } = await world();
    try {
      const view = await controller.read('alice');
      const claude = view.runtimes.find((entry) => entry.runtime === 'claude');
      expect(claude?.efforts.opus).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
      const body = { agents: { main: { plan: [{ runtime: 'claude', model: 'opus', effort: 'high' }] } } };
      expect((await controller.save('alice', body)).settings).toEqual(body);
    } finally {
      await app.close();
    }
  });

  it("offers the priced models of a connected runtime after env's, and accepts them", async () => {
    const { app, controller } = await world();
    try {
      await storePrices(app, 'claude', ['opus', 'priced-new']);
      const view = await controller.read('alice');
      const claude = view.runtimes.find((entry) => entry.runtime === 'claude')?.models ?? [];
      expect(claude).toContain('priced-new');
      expect(claude.indexOf('opus')).toBeLessThan(claude.indexOf('priced-new'));
      expect(claude.filter((model) => model === 'opus')).toHaveLength(1);
      const body = { agents: { main: { plan: [{ runtime: 'claude', model: 'priced-new' }] } } };
      expect((await controller.save('alice', body)).settings).toEqual(body);
      const other = { agents: { main: { plan: [{ runtime: 'claude', model: 'in-neither' }] } } };
      await expect(controller.save('alice', other)).rejects.toThrow(/claude:in-neither.*unknown model/);
    } finally {
      await app.close();
    }
  });

  it('offers a priced model under the id its CLI takes, once, and accepts that id only', async () => {
    const { app, controller } = await world({ AGENTS_PLAN: 'claude:claude-opus-5-5,cursor:grok' });
    try {
      await storePrices(app, 'claude', ['claude-opus-5.5', 'claude-haiku-5.5']);
      const view = await controller.read('alice');
      const claude = view.runtimes.find((entry) => entry.runtime === 'claude')?.models ?? [];
      expect(claude).toEqual(['claude-opus-5-5', 'claude-haiku-5-5']);
      const body = { agents: { main: { plan: [{ runtime: 'claude', model: 'claude-haiku-5-5' }] } } };
      expect((await controller.save('alice', body)).settings).toEqual(body);
      const dotted = { agents: { main: { plan: [{ runtime: 'claude', model: 'claude-haiku-5.5' }] } } };
      await expect(controller.save('alice', dotted)).rejects.toThrow(/claude:claude-haiku-5\.5.*unknown model/);
    } finally {
      await app.close();
    }
  });

  it("lists and accepts env's models only, and says so, when no price table can be read", async () => {
    const { app, controller } = await world();
    try {
      const view = await controller.read('alice');
      expect(view.modelsLimited).toBe(true);
      expect(view.runtimes.find((entry) => entry.runtime === 'cursor')?.models).toEqual(['grok']);
      const body = { agents: { main: { plan: [{ runtime: 'cursor', model: 'grok' }] } } };
      expect((await controller.save('alice', body)).settings).toEqual(body);
    } finally {
      await app.close();
    }
  });

  it('gives the machine token the defaults and refuses its PUT', async () => {
    const { app, repo, controller } = await world();
    try {
      await repo.save('machine', MINE);
      const view = await controller.read(null);
      expect(view.settings).toEqual({});
      expect(view.defaults.agents.main.plan).toEqual(['claude:opus', 'cursor:grok', 'codex:gpt']);
      expect(view.runtimes.map((entry) => entry.runtime)).toEqual(['cursor', 'claude']);
      expect(() => controller.save(null, MINE)).toThrow(ForbiddenException);
    } finally {
      await app.close();
    }
  });

  it('shows the defaults of agents that name a level while their model list is not loaded', async () => {
    const levels = {
      CURSOR_API_KEY: '',
      AGENTS_PLAN: 'cursor:grok:high',
      AGENTS_IMPLEMENT: 'cursor:grok:high',
      AGENTS_REVIEW: 'cursor:grok:high',
    };
    const { app, controller, credentials } = await world(levels);
    try {
      expect(runtimeFor('cursor').listLoaded()).toBe(false);
      const view = await controller.read('alice');
      expect(view.defaults.agents.main.plan).toEqual(['cursor:grok:high']);
      expect(view.runtimes.map((entry) => entry.runtime)).not.toContain('cursor');
      const cursor = fakeConnection({ id: 'cursor', fields: ['CURSOR_API_KEY'] });
      await credentials.store(cursor, 'alice', { CURSOR_API_KEY: 'crsr-alice-1234' }, null);
      const connected = await controller.read('alice');
      expect(connected.runtimes.find((entry) => entry.runtime === 'cursor')?.models).toContain('grok');
    } finally {
      await app.close();
    }
  });

  it('lists every server setting, each found in the real defaults.env', async () => {
    const { app, controller } = await world();
    try {
      const shown = (await controller.read('alice')).server.map((entry) => entry.name);
      expect([...shown].sort()).toEqual([...SERVER_NAMES, ...PROCESS_ENV_NAMES].sort());
    } finally {
      await app.close();
    }
  });

  it('shows secrets only as set or not set', async () => {
    const { app, controller } = await world();
    try {
      const view = await controller.read('alice');
      const named = Object.fromEntries(view.server.map((entry) => [entry.name, entry.value]));
      expect(named.SWARMLOOP_SECRET).toBe('set');
      expect(named.SWARMLOOP_TOKEN).toBe('not set');
      expect(Object.keys(named)).toEqual(
        expect.arrayContaining(['PROJECT_HOSTS_ALLOW', 'SANDBOX_EGRESS', 'SANDBOX_DOCKER_RUNTIME']),
      );
      expect(view.server.find((entry) => entry.name === 'AGENTS_PARALLEL')).toMatchObject({
        group: 'Pipeline limits and maintenance.',
        description:
          "Upper bound on agent containers of the steps, reviewers and conflict agents at once on the whole server; empty means the machine decides by Docker's CPUs and memory; the planner's run on top.",
      });
      expect(named.MAX_RUN_USD).toBe(String(testEnv().MAX_RUN_USD));
      expect(JSON.stringify(view)).not.toMatch(/sk-secret-anthropic|top-secret-value/);
    } finally {
      await app.close();
    }
  });

  it('shows where each setting comes from, with secrets still masked', async () => {
    const sources = new SettingSources({
      MAX_RUN_USD: 'environment',
      SWARMLOOP_SECRET: '.env',
      PROJECT_HOSTS_ALLOW: '.env',
      SANDBOX_EGRESS: 'default',
    });
    const { app, controller } = await world({}, sources);
    try {
      const server = (await controller.read('alice')).server;
      const found = (name: string) => server.find((entry) => entry.name === name);
      expect(found('MAX_RUN_USD')?.source).toBe('environment');
      expect(found('SANDBOX_EGRESS')?.source).toBe('default');
      expect(found('PROJECT_HOSTS_ALLOW')?.source).toBe('.env');
      expect(found('SWARMLOOP_SECRET')).toMatchObject({ source: '.env', value: 'set' });
      expect(found('SWARMLOOP_TOKEN')).toMatchObject({ source: 'default', value: 'not set' });
    } finally {
      await app.close();
    }
  });

  it('shows the source of each boot on its own', async () => {
    const { app, repo, root, credentials } = await world();
    const file = join(root, 'sources.env');
    await writeFile(file, 'MAX_RETURNS=7\n');
    const first = await Test.createTestingModule({ imports: [SwarmloopConfigModule.forRoot(file, {})] }).compile();
    const second = await Test.createTestingModule({
      imports: [SwarmloopConfigModule.forRoot(file, { MAX_RETURNS: '9' })],
    }).compile();
    try {
      const sourceOf = async (module: typeof first) => {
        const service = new SettingsService(
          module.get(AppConfig),
          repo,
          new StoredModels(app.get(RuntimeModelsRepository), new SystemClock()),
          credentials,
          module.get(SettingSources),
          module.get(DefaultsLayout),
          app.get(RetentionSetting),
          { isAdmin: async (login: string) => login === 'ada' } as PeopleService,
        );
        return (await service.view('alice')).server.find((entry) => entry.name === 'MAX_RETURNS');
      };
      expect(await sourceOf(first)).toMatchObject({ source: '.env', value: '7' });
      expect(await sourceOf(second)).toMatchObject({ source: 'environment', value: '9' });
    } finally {
      await second.close();
      await first.close();
      await app.close();
    }
  });
});

describe('the settings routes', () => {
  async function serve(saveRetention: jest.Mock) {
    const module = await Test.createTestingModule({
      controllers: [SettingsController],
      providers: [{ provide: SettingsService, useValue: { saveRetention, save: jest.fn() } }],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as { port: number };
    const put = (path: string, body: unknown) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }).then(async (response) => ({ status: response.status, body: (await response.json()) as { message: string } }));
    return { app, put };
  }

  it('refuses a body of the wrong shape with 400 naming the field and stores nothing', async () => {
    const saveRetention = jest.fn().mockResolvedValue({});
    const { app, put } = await serve(saveRetention);
    try {
      const flag = await put('/settings', { paysPastLimit: 'yes' });
      expect(flag.status).toBe(400);
      expect(flag.body.message).toBe('"paysPastLimit" must be a boolean');
      const days = await put('/settings/retention', { days: 5 });
      expect(days.status).toBe(400);
      expect(days.body.message).toBe('days must be 3, 7, 30 or null for never');
      expect(saveRetention).not.toHaveBeenCalled();
      expect((await put('/settings/retention', { days: 7 })).status).toBe(200);
      expect(saveRetention).toHaveBeenCalledWith(null, { days: 7 });
    } finally {
      await app.close();
    }
  });
});
