import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { IntegrationCardsView, SignInView } from '../../contract/people/connections';
import { LiveWatches } from '../../live/watch-registry';
import { ClaudeConnection } from '../../integrations/agent-runtime/claude/connection';
import { FakeCliSandbox } from '../../testing/fakes/fake-cli';
import { startFakeModelApi, type FakeModelApi } from '../../testing/fakes/fake-model-api';
import { call, start, type Started } from '../connections/connection-catalog.spec-helpers';

const TOKEN = 'sk-ant-oat01-good-token-1234';
const LINK = 'https://claude.ai/oauth/authorize?code=true';
const PROMPT = `Open this link:\n${LINK}\nPaste the code here:`;

describe('signing in with a CLI', () => {
  let started: Started;
  let api: FakeModelApi;
  let cli: FakeCliSandbox;
  let logged: string[];

  const base = () => `${started.url}/claude/sign-in`;
  const begin = async (actor: string | null = 'alice') => {
    const response = await call(base(), actor, 'POST');
    return { response, view: (await response.json()) as SignInView };
  };
  const poll = async (id: string, actor: string | null = 'alice') =>
    (await (await call(`${base()}/${id}`, actor)).json()) as SignInView;
  const settled = async (id: string) => {
    let view = await poll(id);
    for (let tries = 0; tries < 500 && (view.state === 'waiting' || view.state === 'code'); tries += 1) {
      view = await poll(id);
    }
    return view;
  };
  const rows = () => started.app.get(DataSource).query<Record<string, unknown>[]>('SELECT * FROM integration_secrets');

  beforeEach(async () => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.join(' ')));
    }
    api = await startFakeModelApi(TOKEN);
    cli = new FakeCliSandbox();
    started = await start({}, [new ClaudeConnection(api.url)], '', cli);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await started.close();
    await api.close();
  });

  it('shows the link, takes the code, and stores the token only after it passes', async () => {
    const { view } = await begin();
    expect(view).toMatchObject({ state: 'waiting', link: null });
    cli.children[0].say(PROMPT);
    expect(await poll(view.id)).toMatchObject({ state: 'code', link: LINK });
    expect(await rows()).toEqual([]);

    const sent = await call(`${base()}/${view.id}/code`, 'alice', 'POST', { code: 'the-code-9876' });
    expect(await sent.json()).toMatchObject({ state: 'waiting' });
    expect(cli.children[0].written).toEqual(['the-code-9876\n']);

    cli.children[0].say(`\nYour token:\n${TOKEN}\n`);
    cli.children[0].exit(0);
    expect(await settled(view.id)).toMatchObject({ state: 'done', message: null });
    expect(await rows()).toMatchObject([{ connection: 'claude' }]);
    expect(api.seen[0]).toMatchObject({ authorization: `Bearer ${TOKEN}` });
    expect(cli.removed).toContain(cli.children[0].containerName);
    const cards = (await (await call(started.url, 'alice')).json()) as IntegrationCardsView;
    expect(cards.cards[0]).toMatchObject({ status: 'connected' });
  });

  it("stores nothing and shows the provider's message when the token fails its test", async () => {
    const { view } = await begin();
    cli.children[0].say(`${PROMPT}\nsk-ant-oat01-wrong-token-0000\n`);
    cli.children[0].exit(0);
    const end = await settled(view.id);
    expect(end).toMatchObject({ state: 'failed', message: 'The key was rejected by the fake model API' });
    expect(await rows()).toEqual([]);
  });

  it("ends failed with the CLI's own message when it exits with an error", async () => {
    const { view } = await begin();
    cli.children[0].complain('Error: the login was denied');
    cli.children[0].exit(1);
    expect(await settled(view.id)).toMatchObject({ state: 'failed', message: 'Error: the login was denied' });
    expect(await rows()).toEqual([]);
  });

  it('ends failed and removes the container when nobody finishes before the deadline', async () => {
    const { view } = await begin();
    cli.children[0].say(PROMPT);
    started.clock.advance(10 * 60 * 1000);
    expect(await poll(view.id)).toMatchObject({ state: 'failed', message: 'the sign-in timed out' });
    expect(cli.removed).toContain(cli.children[0].containerName);
    expect(cli.children[0].stdinEnded).toBe(true);
    expect(await rows()).toEqual([]);
  });

  it('ends a session that nobody polls at its deadline and frees its container', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const { view } = await begin();
      cli.children[0].say(PROMPT);
      jest.advanceTimersByTime(10 * 60 * 1000);
      expect(await poll(view.id)).toMatchObject({ state: 'failed', message: 'the sign-in timed out' });
      expect(cli.removed).toContain(cli.children[0].containerName);
      expect(cli.children[0].stdinEnded).toBe(true);
      expect(await rows()).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  describe('watched by the page', () => {
    type Part = { part: { view?: SignInView; changed?: Partial<SignInView> } };

    /** The sockets of two people; `next(login)` waits for the next message that login gets. */
    function sockets() {
      const watches = started.app.get(LiveWatches);
      const sent: Record<string, Part[]> = { alice: [], bob: [] };
      const waiting: Record<string, (() => void) | undefined> = {};
      for (const login of ['alice', 'bob']) {
        watches.connect({
          id: login,
          login,
          emit: (_event, payload) => {
            sent[login].push(payload as Part);
            waiting[login]?.();
          },
        });
      }
      const next = (login: string) => new Promise<void>((done) => (waiting[login] = done));
      const watch = (login: string, id: string) => watches.watch(login, 'signIn', { id: 'claude', session: id });
      return { sent, next, watch };
    }

    it('sends the owner the whole view, then what changed after the code and after the CLI ends, and another login nothing', async () => {
      const { sent, next, watch } = sockets();
      const { view } = await begin();
      await watch('alice', view.id);
      await watch('bob', view.id);
      expect(sent.alice[0].part.view).toMatchObject({ state: 'waiting', link: null });

      cli.children[0].say(PROMPT);
      const afterCode = next('alice');
      await call(`${base()}/${view.id}/code`, 'alice', 'POST', { code: 'the-code-9876' });
      await afterCode;
      expect(sent.alice[1].part.changed).toMatchObject({ link: LINK });

      const afterExit = next('alice');
      cli.children[0].say(`\nYour token:\n${TOKEN}\n`);
      cli.children[0].exit(0);
      await afterExit;
      expect(sent.alice[2].part.changed).toMatchObject({ state: 'done' });
      expect(sent.bob).toEqual([]);
    });

    it('sends the owner the failed state when the CLI exits with an error', async () => {
      const { sent, next, watch } = sockets();
      const { view } = await begin();
      await watch('alice', view.id);
      const ended = next('alice');
      cli.children[0].complain('Error: the login was denied');
      cli.children[0].exit(1);
      await ended;
      expect(sent.alice[1].part.changed).toMatchObject({ state: 'failed', message: 'Error: the login was denied' });
    });

    it('sends the owner the failed state at the deadline with nobody polling', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      try {
        const { sent, next, watch } = sockets();
        const { view } = await begin();
        await watch('alice', view.id);
        const ended = next('alice');
        jest.advanceTimersByTime(10 * 60 * 1000);
        await ended;
        expect(sent.alice[1].part.changed).toMatchObject({ state: 'failed', message: 'the sign-in timed out' });
      } finally {
        jest.useRealTimers();
      }
    });
  });

  it('puts the token and the code in no view, message or log', async () => {
    const { view } = await begin();
    cli.children[0].say(PROMPT);
    await call(`${base()}/${view.id}/code`, 'alice', 'POST', { code: 'the-code-9876' });
    cli.children[0].say(`\n${TOKEN}\n`);
    cli.children[0].exit(2);
    const end = await settled(view.id);
    expect(end.state).toBe('failed');
    for (const text of [JSON.stringify(end), ...logged]) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain('the-code-9876');
    }
  });

  it("refuses another person's session, and any call without a person", async () => {
    const { view } = await begin();
    expect((await call(`${base()}/${view.id}`, 'bob')).status).toBe(403);
    expect((await call(`${base()}/${view.id}/code`, 'bob', 'POST', { code: 'x' })).status).toBe(403);
    expect((await call(`${base()}/${view.id}`, null)).status).toBe(403);
    expect((await call(base(), null, 'POST')).status).toBe(403);
    expect((await call(`${base()}/unknown`, 'alice')).status).toBe(404);
    expect(await poll(view.id)).toMatchObject({ state: 'waiting' });
  });

  it('refuses an empty code and writes nothing to the CLI', async () => {
    const { view } = await begin();
    const response = await call(`${base()}/${view.id}/code`, 'alice', 'POST', { code: '  ' });
    expect(response.status).toBe(400);
    expect(cli.children[0].written).toEqual([]);
  });

  it('replaces the older session of the same person when a new one starts', async () => {
    const first = (await begin()).view;
    const second = (await begin()).view;
    expect(second.id).not.toBe(first.id);
    expect((await call(`${base()}/${first.id}`, 'alice')).status).toBe(404);
    expect(cli.removed).toContain(cli.children[0].containerName);
    expect(cli.removed).not.toContain(cli.children[1].containerName);
  });

  it('answers 404 for an unknown connection and 400 for one without a sign-in', async () => {
    const response = await call(`${started.url}/unknown/sign-in`, 'alice', 'POST');
    expect(response.status).toBe(404);
    await started.close();
    started = await start({}, [{ ...new ClaudeConnection(api.url), signIn: undefined } as never], '', cli);
    expect((await call(`${started.url}/claude/sign-in`, 'alice', 'POST')).status).toBe(400);
  });

  it('lists the sign-in flow after the key flow', async () => {
    const cards = (await (await call(started.url, 'alice')).json()) as IntegrationCardsView;
    expect(cards.cards[0].flows.map((flow) => flow.kind)).toEqual(['secret', 'cli-code']);
  });

  it('removes the container of a session that is still running when the server stops', async () => {
    await begin();
    await started.app.close();
    expect(cli.removed).toContain(cli.children[0].containerName);
  });
});
