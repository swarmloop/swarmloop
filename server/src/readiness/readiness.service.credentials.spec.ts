import 'reflect-metadata';
import { SecretBox } from '../auth/tokens/secret-box';
import { PersonalCredentials } from '../auth/tokens/personal-credentials.service';
import type { ConnectionsService } from '../auth/connections/connections.service';
import type { SwarmloopEnv } from '../config/env/env';
import { IntegrationSecretRepository } from '../history/accounts/integration-secret.repository';
import { UserSettingRepository } from '../history/accounts/user-setting.repository';
import { repositoryDatabase } from '../history/repository.spec-helpers';
import { runtimeFor } from '../integrations/agent-runtime/agent-runtime.registry';
import { fakeConnection } from '../testing/fakes/fake-connection';
import { ReadinessModelCredential } from './model-credential';
import { readinessWorld, GB } from './readiness.service.spec-helpers';
import type { ReadinessService } from './readiness.service';

describe('ReadinessService credentials', () => {
  const { world, setup, remote, itemOf } = readinessWorld();

  describe('model credential of a person', () => {
    const CLAUDE = {
      AGENTS_PLAN: 'claude:m',
      AGENTS_IMPLEMENT: 'claude:m',
      AGENTS_REVIEW: 'claude:m',
      CURSOR_API_KEY: '',
    };

    /** A service whose person view reads a real store on the same config as the service. */
    async function withPerson(
      env: Partial<SwarmloopEnv>,
      body: (service: ReadinessService, store: PersonalCredentials, settings: UserSettingRepository) => Promise<void>,
    ): Promise<void> {
      const db = await repositoryDatabase();
      try {
        let store!: PersonalCredentials;
        const settings = db.app.get(UserSettingRepository);
        const service = setup(env, 50 * GB, (own) => {
          store = new PersonalCredentials(
            db.app.get(IntegrationSecretRepository),
            new SecretBox('k'),
            world.clock,
            own,
          );
          return new ReadinessModelCredential(own, store, settings);
        });
        await body(service, store, settings);
      } finally {
        await db.close();
      }
    }

    const credentialOf = async (service: ReadinessService, login: string | null) =>
      (await service.report(login)).items.find((item) => item.id === 'model-credential');

    it('links a missing runtime to its card', async () => {
      expect(await itemOf(setup(CLAUDE), 'model-credential')).toMatchObject({
        status: 'fail',
        link: '/connections#claude',
      });
    });

    it('is ok with nothing to do when the person connected the runtime', () =>
      withPerson(CLAUDE, async (service, store) => {
        const claude = fakeConnection({ id: 'claude', fields: ['ANTHROPIC_API_KEY'] });
        await store.store(claude, 'alice', { ANTHROPIC_API_KEY: 'sk-ant-alice-1234' }, null);
        expect(await credentialOf(service, 'alice')).toMatchObject({ status: 'ok', action: 'nothing to do' });
      }));

    describe('when the agents name a level and the model list of their runtime is not loaded', () => {
      const LEVELS = {
        AGENTS_PLAN: 'cursor:grok-4.7:high',
        AGENTS_IMPLEMENT: 'cursor:grok-4.7:high',
        AGENTS_REVIEW: 'cursor:grok-4.7:high',
        CURSOR_API_KEY: '',
      };

      it('names the missing runtime and links its card, for a person and for the server', () =>
        withPerson(LEVELS, async (service) => {
          expect(runtimeFor('cursor').listLoaded()).toBe(false);
          expect(await credentialOf(service, 'alice')).toMatchObject({
            status: 'fail',
            line: expect.stringContaining('cursor has no credential for you'),
            link: '/connections#cursor',
          });
          expect(await credentialOf(service, null)).toMatchObject({
            status: 'fail',
            line: 'CURSOR_API_KEY is missing',
            link: '/connections#cursor',
          });
        }));

      it('is ok once the person connected the runtime', () =>
        withPerson(LEVELS, async (service, store) => {
          const cursor = fakeConnection({ id: 'cursor', fields: ['CURSOR_API_KEY'] });
          await store.store(cursor, 'alice', { CURSOR_API_KEY: 'crsr-alice-1234' }, null);
          expect(await credentialOf(service, 'alice')).toMatchObject({ status: 'ok' });
        }));
    });

    it("moves a person's time when their own credential changes, for every later read, and no one else's", () =>
      withPerson(CLAUDE, async (service, store) => {
        const first = await service.report('alice');
        await service.report('bob');
        world.clock.advance(30_000);
        const claude = fakeConnection({ id: 'claude', fields: ['ANTHROPIC_API_KEY'] });
        await store.store(claude, 'alice', { ANTHROPIC_API_KEY: 'sk-ant-alice-1234' }, null);

        const changed = await service.report('alice');
        expect(changed.changedAt).toBe(world.clock.iso());
        expect(changed.changedAt).not.toBe(first.changedAt);

        world.clock.advance(10_000);
        expect((await service.report('alice')).changedAt).toBe(changed.changedAt);
        expect((await service.report('bob')).changedAt).toBe(first.changedAt);
      }));

    it('tells a person with no connection which runtime is missing, and keeps env views env-only', () =>
      withPerson(CLAUDE, async (service, store) => {
        const claude = fakeConnection({ id: 'claude', fields: ['ANTHROPIC_API_KEY'] });
        await store.store(claude, 'alice', { ANTHROPIC_API_KEY: 'sk-ant-alice-1234' }, null);
        expect(await credentialOf(service, 'bob')).toMatchObject({
          status: 'fail',
          line: expect.stringContaining('claude has no credential for you'),
          link: '/connections#claude',
        });
        expect(await credentialOf(service, 'machine')).toMatchObject({ status: 'fail' });
        expect(await credentialOf(service, null)).toMatchObject({ status: 'fail' });
        expect((await itemOf(service, 'model-credential')).status).toBe('fail');
      }));

    it("checks the runtimes of the person's saved agents, else the env lists", () =>
      withPerson({ ...CLAUDE, CURSOR_API_KEY: 'key' }, async (service, _store, settings) => {
        expect(await credentialOf(service, 'carol')).toMatchObject({ status: 'fail' });
        await settings.save('carol', { agents: { main: { plan: [{ runtime: 'cursor', model: 'm' }] } } });
        expect(await credentialOf(service, 'carol')).toMatchObject({ status: 'fail' });
        const all = { plan: [{ runtime: 'cursor', model: 'm' }], implement: [{ runtime: 'cursor', model: 'm' }] };
        await settings.save('dana', {
          agents: {
            main: { ...all, review: [{ runtime: 'cursor', model: 'm' }] },
            subtask: { ...all, review: [{ runtime: 'cursor', model: 'm' }] },
          },
        });
        expect(await credentialOf(service, 'dana')).toMatchObject({
          status: 'ok',
          line: 'CURSOR_API_KEY is set for cursor',
          short: 'cursor',
        });
      }));
  });

  describe('code host token', () => {
    function answering(status: number): void {
      global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
        world.fetched.push({ method: init?.method ?? 'GET', url: String(url) });
        return {
          status,
          ok: status < 300,
          url: String(url),
          headers: { get: () => 'application/json' },
          arrayBuffer: async () => Buffer.from('{}'),
        };
      }) as unknown as typeof fetch;
    }

    const github = { GITHUB_BASE_URL: 'https://github.com', GITHUB_TOKEN: 'ghp' };

    it('warns when no token is set, without calling a host', async () => {
      const item = await itemOf(setup(), 'code-host-token');
      expect(item).toMatchObject({
        status: 'warn',
        action: 'Connect GitHub or GitLab in Connections to publish',
        link: '/connections',
        short: 'not set',
      });
      expect(remote()).toEqual([]);
    });

    it('says a person is connected when no token is set but someone connected', async () => {
      const connected = { anyConnected: async () => true } as ConnectionsService;
      const service = setup({}, 50 * GB, undefined, [], connected);
      expect(await itemOf(service, 'code-host-token')).toMatchObject({ status: 'ok', short: 'connected' });
    });

    it('is ok when the host accepts the token, with one GET and nothing else', async () => {
      const service = setup(github);
      answering(200);
      expect(await itemOf(service, 'code-host-token')).toMatchObject({ status: 'ok', short: 'github' });
      expect(remote()).toEqual([{ method: 'GET', url: 'https://api.github.com/user' }]);
    });

    it('fails when the host rejects the token', async () => {
      const service = setup(github);
      answering(401);
      expect(await itemOf(service, 'code-host-token')).toMatchObject({
        status: 'fail',
        line: 'GITHUB_TOKEN was rejected',
        short: 'github',
      });
    });
  });
});
