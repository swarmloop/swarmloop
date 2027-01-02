import { tableNames } from '../../testing/database-text.spec-helpers';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { existsSync, mkdirSync, mkdtempSync, rmSync, readdirSync, readFileSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { ConnectionEntity } from '../../history/accounts/connection-entities';
import { measureStatements } from '../../testing/query-count.spec-helpers';
import type { ConnectionsView } from '../../contract/api';
import { GitAuthError, HostUnavailable } from '../../core/errors/swarmloop-error';
import { runInHaltScope } from '../../core/runtime/halt-scope';
import { StepStopped } from '../../agent/run/step-stopped';
import { Reconciler } from '../../pipeline/reconciler/reconciler';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { RemoteRepositories } from '../../steps/prepare/remote-repositories.service';
import { FAKE_MODEL_KEY } from '../../testing/env.spec-helpers';
import { git } from '../../testing/git-fixture';
import { countQueries, operationEnded } from '../../testing/query-count.spec-helpers';
import { createTestApp, type TestApp } from '../../testing/test-app';
import { redirectOf } from '../sessions/login-problem.spec-helpers';
import { GithubAppService } from '../../integrations/code-host/github/app.service';
import { HostAppsService } from '../oauth/host-apps.service';
import { ConnectionsService } from './connections.service';
import { startFakeHosts, type FakeHost } from '../oauth/fake-hosts.spec-helpers';
import { SecretBox, secretKey } from '../tokens/secret-box';
import { holdNextConnectionRead } from './held-read.spec-helpers';

const TOKEN = 'machine-secret';
const HOUR = 3600 * 1000;

describe('connect GitHub: the app from a manifest, and the tokens of each person', () => {
  let fake: FakeHost;
  let app: TestApp;
  const authed = { authorization: `Bearer ${TOKEN}` };

  beforeEach(async () => {
    fake = await startFakeHosts();
    app = await createTestApp({
      env: {
        GITHUB_BASE_URL: fake.url,
        GITHUB_TOKEN: 'env-token',
        SWARMLOOP_ALLOW: 'github:alice,github:bob',
        SWARMLOOP_TOKEN: TOKEN,
      },
    });
  });
  afterEach(async () => {
    await app.close();
    await fake.stop();
  });

  /** The first-run screen's work: the manifest, GitHub's redirect with a code, and the exchange. */
  async function makeApp(): Promise<void> {
    const manifest = await fetch(`${app.url}/auth/github/manifest`);
    const state = new URL(((await manifest.json()) as { action: string }).action).searchParams.get('state') ?? '';
    const created = await fetch(`${app.url}/auth/github/created?code=manifest-code&state=${state}`, {
      redirect: 'manual',
      headers: { cookie: `swarmloop_state=${state}` },
    });
    expect(created.status).toBe(302);
  }

  /** Signs in with the app, which also keeps the person's tokens. Answers the session cookie. */
  async function signIn(user: string): Promise<string> {
    const start = await fetch(`${app.url}/auth/github/login`, { redirect: 'manual' });
    const state = new URL(start.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const callback = await fetch(`${app.url}/auth/github/callback?code=${user}&state=${state}`, {
      redirect: 'manual',
      headers: { cookie: `swarmloop_state=${state}` },
    });
    expect(callback.status).toBe(302);
    return (
      callback.headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith('swarmloop_session='))
        ?.split(';')[0] ?? ''
    );
  }

  const registry = () => app.app.get(CodeHostRegistry);
  const connections = () => app.app.get(ConnectionsService);
  const lastAuthorization = () => fake.seen[fake.seen.length - 1].authorization;

  it('offers the first-run routes only while no login exists, and only to this machine', async () => {
    expect(await (await fetch(`${app.url}/auth/first-run`)).json()).toEqual({ login: false });
    const response = await fetch(`${app.url}/auth/github/manifest?org=acme`);
    const { action, manifest } = (await response.json()) as { action: string; manifest: Record<string, unknown> };
    const target = new URL(action);
    expect(target.origin + target.pathname).toBe(`${fake.url}/organizations/acme/settings/apps/new`);
    expect(manifest).toMatchObject({
      name: 'swarmloop-127.0.0.1',
      url: 'http://127.0.0.1:3921',
      redirect_url: 'http://127.0.0.1:3921/auth/github/created',
      callback_urls: ['http://127.0.0.1:3921/auth/github/callback'],
      request_oauth_on_install: true,
      default_permissions: {
        contents: 'write',
        pull_requests: 'write',
        workflows: 'write',
        administration: 'write',
        checks: 'read',
        actions: 'write',
        statuses: 'read',
        metadata: 'read',
      },
    });
    expect(manifest.hook_attributes).toBeUndefined();
    const remote = await fetch(`${app.url}/auth/github/manifest`, { headers: { 'x-forwarded-host': 'panel.example' } });
    expect(remote.status).toBe(403);
    expect(
      (await fetch(`${app.url}/auth/github/manifest`, { headers: { ...authed, 'x-forwarded-host': 'panel.example' } }))
        .status,
    ).toBe(403);
    expect((await fetch(`${app.url}/auth/github/manifest`, { headers: authed })).status).toBe(200);
    expect((await fetch(`${app.url}/runs`)).status).toBe(401);
  });

  it('stores the app encrypted, shows no secret on any route, and refuses a second app', async () => {
    await makeApp();
    expect(await (await fetch(`${app.url}/auth/first-run`)).json()).toEqual({ login: true });
    expect((await fetch(`${app.url}/auth/github/manifest`)).status).toBe(403);
    expect((await fetch(`${app.url}/auth/github/manifest`, { headers: authed })).status).toBe(403);
    const [row] = await app.app.get(DataSource).query<Record<string, string>[]>(`SELECT * FROM host_apps`);
    expect(row).toMatchObject({ id: 'github', app_id: '42', slug: 'swarmloop-app', client_id: 'Iv.fake' });
    expect(row.client_secret).not.toBe('fake-client-secret');
    expect(row.private_key).not.toContain('FAKE KEY');
    const box = new SecretBox(secretKey(app.root, ''));
    expect(box.open(row.client_secret)).toBe('fake-client-secret');
    for (const path of ['/auth/providers', '/auth/first-run', '/connections']) {
      const body = await (await fetch(`${app.url}${path}`, { headers: authed })).text();
      expect(body).not.toContain('fake-client-secret');
      expect(body).not.toContain('FAKE KEY');
    }
  });

  it('keeps the user token and the installation of a person who installs and authorizes, and shows no token', async () => {
    await makeApp();
    const alice = await signIn('alice');
    const view = (await (await fetch(`${app.url}/connections`, { headers: { cookie: alice } })).json()) as {
      connections: {
        host: string;
        account: string | null;
        repositories: string[];
        selection: string;
        health: { status: string; expiresAt: string };
      }[];
    };
    const github = view.connections.find((item) => item.host === 'github');
    expect(github).toMatchObject({
      appLabel: 'App',
      installs: true,
      account: 'alice',
      repositories: ['alice/site'],
      selection: 'selected',
      health: { status: 'ok' },
      app: { name: 'swarmloop-app', clientId: 'Iv.fake' },
    });
    expect(JSON.stringify(view)).not.toMatch(/ghu_|ghr_|fake-client-secret/);
    const bob = (await (
      await fetch(`${app.url}/connections`, { headers: { cookie: await signIn('bob') } })
    ).json()) as typeof view;
    expect(bob.connections.find((item) => item.host === 'github')?.account).toBe('bob');
  });

  it('disconnects: the stored tokens are deleted', async () => {
    await makeApp();
    const alice = await signIn('alice');
    const out = await fetch(`${app.url}/connections/github`, { method: 'DELETE', headers: { cookie: alice } });
    expect(out.status).toBe(200);
    expect(await connections().health('github', 'alice')).toBeNull();
    expect(await app.app.get(DataSource).query(`SELECT * FROM connections`)).toEqual([]);
  });

  const github = async (cookie: string) => {
    const view = (await (await fetch(`${app.url}/connections`, { headers: { cookie } })).json()) as {
      connections: {
        host: string;
        repositories: string[];
        unreachable: string[];
        connected: string[];
        app: { madeBy: string | null };
      }[];
    };
    return view.connections.find((item) => item.host === 'github');
  };

  it('lists every repository of the installation over two pages', async () => {
    await makeApp();
    expect((await github(await signIn('bob')))?.repositories).toHaveLength(150);
  });

  /** Restarts the app on a checkouts folder that holds one git checkout, with its stored origin, for each name. */
  async function appWithCheckouts(projects: Record<string, string>): Promise<string> {
    await app.close();
    const checkouts = mkdtempSync(join(tmpdir(), 'swarmloop-connections-checkouts-'));
    app = await createTestApp({
      env: {
        GITHUB_BASE_URL: fake.url,
        GITHUB_TOKEN: 'env-token',
        SWARMLOOP_ALLOW: 'github:alice',
        SWARMLOOP_TOKEN: TOKEN,
        CHECKOUTS_ROOT: checkouts,
      },
    });
    for (const [name, project] of Object.entries(projects)) {
      mkdirSync(join(checkouts, name), { recursive: true });
      git(join(checkouts, name), ['init', '-q']);
      await app.app.get(CheckoutRepository).saveCheckout(name, '', `${fake.url}/${project}.git`);
    }
    return checkouts;
  }

  it('names the checkouts that neither the installation nor the server token reaches, and says nothing when all are reached', async () => {
    const checkouts = await appWithCheckouts({ a: 'acme/site', b: 'Zed/api', c: 'alice/site' });
    try {
      fake.hidden.add('env-token:Zed/api');
      await makeApp();
      const alice = await signIn('alice');
      // alice/site is in the installation, acme/site is seen by the server token, Zed/api by neither
      expect((await github(alice))?.unreachable).toEqual(['Zed/api']);
      fake.hidden.clear();
      app.clock.advance(60_000);
      expect((await github(alice))?.unreachable).toEqual([]);
    } finally {
      rmSync(checkouts, { recursive: true, force: true });
    }
  });

  it('reads the origins of all checkouts in one statement, inside the read budget of GET /connections', async () => {
    const checkouts = await appWithCheckouts({ a: 'acme/site', b: 'Zed/api', c: 'alice/site' });
    try {
      fake.hidden.add('env-token:Zed/api');
      fake.hidden.add('env-token:acme/site');
      await makeApp();
      const alice = await signIn('alice');
      await github(alice);
      // The origins are reused for 30 s, so the counted request comes after they have run out.
      app.clock.advance(60_000);
      const ended = operationEnded('GET /connections');
      const counted = await countQueries(app.app, async () => {
        const shown = await github(alice);
        return { shown, report: await ended };
      });
      expect(counted.result.report.statements.length).toBeLessThanOrEqual(8);
      expect(counted.findings).toEqual([]);
      expect(counted.sources.filter((sql) => sql.includes('"checkouts"'))).toHaveLength(1);
      expect(counted.result.shown?.unreachable).toEqual(['acme/site', 'Zed/api']);
    } finally {
      rmSync(checkouts, { recursive: true, force: true });
    }
  });

  const away = { 'x-forwarded-host': 'panel.example' };
  const replace = (headers: Record<string, string>) =>
    fetch(`${app.url}/connections/github/app`, { method: 'POST', headers });
  const stateOf = async (response: Response): Promise<string> =>
    new URL(((await response.json()) as { action: string }).action).searchParams.get('state') ?? '';
  const created = (state: string, headers: Record<string, string> = {}) =>
    fetch(`${app.url}/auth/github/created?code=manifest-code&state=${state}`, {
      redirect: 'manual',
      headers: { ...headers, cookie: `swarmloop_state=${state}` },
    });

  it('lets only the maker or an admin replace the app, and then shows the first-run form', async () => {
    await makeApp();
    // Until the first person signs in through the app it has no maker, and only an admin may replace it.
    const admin = (await app.sessionCookie('test-admin')).cookie;
    expect((await github(admin))?.app.madeBy).toBeNull();
    const alice = await signIn('alice');
    const bob = await signIn('bob');
    // The first person to sign in through the new app is its maker; the second one is not.
    expect((await github(alice))?.app.madeBy).toBe('alice');
    const refused = await replace({ cookie: bob });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { message: string }).message).toBe('Only alice or an admin can replace this app');
    expect(await app.app.get(DataSource).query(`SELECT * FROM host_apps`)).toHaveLength(1);
    const started = await replace({ cookie: alice, ...away });
    expect(started.status).toBe(201);
    expect(((await started.json()) as { manifest: { public: boolean } }).manifest.public).toBe(false);
    expect((await replace(authed)).status).toBe(201);
    expect((await github(alice))?.connected).toEqual(['alice', 'bob']);
    expect((await github(bob))?.connected).toEqual([]);
    // The first-run routes stay shut while the old app exists.
    expect((await fetch(`${app.url}/auth/github/manifest`)).status).toBe(403);
  });

  it('keeps the old app and every connection until GitHub returns the new one, then swaps them', async () => {
    await makeApp();
    const alice = await signIn('alice');
    await signIn('bob');
    const before = app.app.get(HostAppsService).find('github');
    const started = await replace({ cookie: alice, ...away });
    const state = await stateOf(started);
    expect(started.headers.getSetCookie().join(';')).toContain(`swarmloop_state=${state}`);
    expect(app.app.get(HostAppsService).find('github')).toEqual(before);
    expect(await connections().tokenFor('github', 'alice')).toBe('ghu_alice_1');
    expect(await connections().tokenFor('github', 'bob')).toBe('ghu_bob_1');
    const saved = jest.spyOn(app.app.get(HostAppsService), 'save');
    const dropped = jest.spyOn(connections(), 'disconnectAll');
    const returned = await created(state, away);
    expect(returned.status).toBe(302);
    expect(returned.headers.get('location')).toContain('/installations/new');
    expect(app.app.get(HostAppsService).find('github')?.madeBy).toBe('alice');
    expect(await connections().loginsOn('github')).toEqual([]);
    expect(saved.mock.invocationCallOrder[0]).toBeLessThan(dropped.mock.invocationCallOrder[0]);
  });

  it('leaves the app and the connections as they were when the new app is never returned', async () => {
    await makeApp();
    const alice = await signIn('alice');
    const before = app.app.get(HostAppsService).find('github');
    expect((await replace({ cookie: alice, ...away })).status).toBe(201);
    app.clock.advance(11 * 60 * 1000);
    expect(app.app.get(HostAppsService).find('github')).toEqual(before);
    expect(await connections().loginsOn('github')).toEqual(['alice']);
  });

  it('refuses a created call from another machine that holds a plain state while an app exists', async () => {
    await makeApp();
    await signIn('alice');
    const begin = await fetch(`${app.url}/auth/github/login`, { redirect: 'manual' });
    const state = new URL(begin.headers.get('location') ?? '').searchParams.get('state') ?? '';
    expect(redirectOf(await created(state, away))).toEqual({ path: '/login', query: { error: 'expired' } });
    expect(await connections().loginsOn('github')).toEqual(['alice']);
  });

  it('sends a Replace app failure back to Connections, with a replace state or with only a session', async () => {
    await makeApp();
    const alice = await signIn('alice');
    const noCode = async (state: string) =>
      fetch(`${app.url}/auth/github/created?state=${state}`, {
        redirect: 'manual',
        headers: { ...away, cookie: `swarmloop_state=${state}` },
      });
    expect(redirectOf(await noCode(await stateOf(await replace({ cookie: alice, ...away }))))).toEqual({
      path: '/connections',
      query: { error: 'expired' },
    });
    jest.spyOn(app.app.get(GithubAppService), 'convert').mockRejectedValueOnce(new Error('github is down'));
    const failed = redirectOf(await created(await stateOf(await replace({ cookie: alice, ...away })), away));
    expect(failed).toEqual({
      path: '/connections',
      query: { error: 'host', host: 'github', reason: 'github is down' },
    });
    const lost = await fetch(`${app.url}/auth/github/created?code=manifest-code&state=forged`, {
      redirect: 'manual',
      headers: { ...away, cookie: alice },
    });
    expect(redirectOf(lost)).toEqual({ path: '/connections', query: { error: 'expired' } });
    expect(await connections().loginsOn('github')).toEqual(['alice']);
  });

  it('opens the install step of the new app after Replace app, although people had connected to the old one', async () => {
    await makeApp();
    await signIn('alice');
    expect((await fetch(`${app.url}/auth/github/install`)).status).toBe(403);
    expect((await created(await stateOf(await replace(authed)))).status).toBe(302);
    const install = await fetch(`${app.url}/auth/github/install`);
    expect(install.status).toBe(200);
    expect(install.headers.getSetCookie().join(';')).toContain('swarmloop_state=');
  });

  it("lets an admin's token replace the app, stored as made by first-run, and the first-run form returns", async () => {
    await makeApp();
    const [row] = await app.app.get(DataSource).query<Record<string, string>[]>(`SELECT made_by FROM host_apps`);
    expect(row.made_by).toBe('first-run');
    const started = await replace(authed);
    expect(started.status).toBe(201);
    expect((await created(await stateOf(started))).status).toBe(302);
    expect(app.app.get(HostAppsService).find('github')?.madeBy).toBe('test-admin');
  });

  it('runs of person A call the host with the token of A, those of B with B, and a run with no starter with the env token', async () => {
    await makeApp();
    await signIn('alice');
    await signIn('bob');
    const draft = {
      project: 'acme/site',
      source: 'feature',
      target: 'main',
      title: 'Title',
      summary: 'Body',
      draft: true,
    };
    for (const [startedBy, token] of [
      ['alice', 'Bearer ghu_alice_1'],
      ['bob', 'Bearer ghu_bob_1'],
      ['machine', 'Bearer env-token'],
      [null, 'Bearer env-token'],
    ] as const) {
      const host = (await registry().forRun(startedBy, 'github')).byName('github');
      await host.openMergeRequest(draft);
      expect(lastAuthorization()).toBe(token);
    }
    const origin = `${fake.url}/acme/site.git`;
    expect((await registry().forRun('alice')).pushAuth(origin).url).toContain('ghu_alice_1');
    expect((await registry().forRun('bob')).pushAuth(origin).url).toContain('ghu_bob_1');
  });

  it('refreshes the token before it ends, once for concurrent calls', async () => {
    await makeApp();
    await signIn('alice');
    const refreshes = () => fake.seen.filter((call) => call.body.includes('refresh_token')).length;
    expect(await connections().tokenFor('github', 'alice')).toBe('ghu_alice_1');
    expect(refreshes()).toBe(0);
    app.clock.advance(HOUR - 60 * 1000);
    const tokens = await Promise.all([1, 2, 3].map(() => connections().tokenFor('github', 'alice')));
    expect(tokens).toEqual(['ghu_alice_2', 'ghu_alice_2', 'ghu_alice_2']);
    expect(refreshes()).toBe(1);
    expect((await connections().health('github', 'alice'))?.status).toBe('ok');
  });

  it('gives a caller whose read is older than the end of a refresh the same new token, with one refresh request', async () => {
    await makeApp();
    await signIn('alice');
    app.clock.advance(HOUR - 60 * 1000);
    const held = holdNextConnectionRead(app);
    const late = connections().tokenFor('github', 'alice');
    await held.read;
    expect(await connections().tokenFor('github', 'alice')).toBe('ghu_alice_2');
    held.release();
    expect(await late).toBe('ghu_alice_2');
    expect(fake.seen.filter((call) => call.body.includes('refresh_token'))).toHaveLength(1);
  });

  it('refuses a caller whose read is older than a refused refresh, with one refresh request', async () => {
    await makeApp();
    await signIn('alice');
    fake.revoked.add('ghr_alice_1');
    app.clock.advance(HOUR);
    const held = holdNextConnectionRead(app);
    const late = connections().tokenFor('github', 'alice');
    await held.read;
    await expect(connections().tokenFor('github', 'alice')).rejects.toThrow(GitAuthError);
    held.release();
    await expect(late).rejects.toThrow(GitAuthError);
    expect(fake.seen.filter((call) => call.body.includes('refresh_token'))).toHaveLength(1);
    expect((await connections().health('github', 'alice'))?.status).toBe('broken');
  });

  it('does not mark a connection broken when the host is unavailable, and refreshes again on the next call', async () => {
    await makeApp();
    await signIn('alice');
    app.clock.advance(HOUR - 60 * 1000);
    const down = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('', { status: 503, headers: { 'retry-after': '0' } }));
    await expect(connections().tokenFor('github', 'alice')).rejects.toBeInstanceOf(HostUnavailable);
    down.mockRestore();
    expect((await connections().health('github', 'alice'))?.status).toBe('ok');
    expect(await connections().tokenFor('github', 'alice')).toBe('ghu_alice_2');
  });

  it('ends a halted caller of a shared refresh at once, and leaves the refresh to the other caller', async () => {
    await makeApp();
    await signIn('alice');
    expect(await connections().tokenFor('github', 'alice')).toBe('ghu_alice_1');
    app.clock.advance(HOUR - 60 * 1000);
    const halt = new AbortController();
    const halted = runInHaltScope(halt.signal, () => connections().tokenFor('github', 'alice'));
    const other = connections().tokenFor('github', 'alice');
    halt.abort(new StepStopped());
    await expect(halted).rejects.toBeInstanceOf(StepStopped);
    await expect(other).resolves.toBe('ghu_alice_2');
    expect(fake.seen.filter((call) => call.body.includes('refresh_token'))).toHaveLength(1);
  });

  it('marks a revoked connection broken and refuses its runs with GitAuthError until the person reconnects', async () => {
    await makeApp();
    await signIn('alice');
    fake.revoked.add('ghr_alice_1');
    app.clock.advance(HOUR);
    await expect(connections().tokenFor('github', 'alice')).rejects.toThrow(GitAuthError);
    expect((await connections().health('github', 'alice'))?.status).toBe('broken');
    await expect(registry().forRun('alice', 'github')).rejects.toThrow('Reconnect GitHub');
    await signIn('alice');
    expect((await connections().health('github', 'alice'))?.status).toBe('ok');
    await expect(registry().forRun('alice', 'github')).resolves.toBeDefined();
  });

  it('does not let a stranger in after Disconnect when nobody is listed, except on this machine', async () => {
    await app.close();
    const checkouts = mkdtempSync(join(tmpdir(), 'swarmloop-connections-checkouts-'));
    app = await createTestApp({
      env: { GITHUB_BASE_URL: fake.url, SWARMLOOP_TOKEN: TOKEN, CHECKOUTS_ROOT: checkouts },
    });
    await makeApp();
    const alice = await signIn('alice');
    await fetch(`${app.url}/connections/github`, { method: 'DELETE', headers: { cookie: alice } });
    const start = await fetch(`${app.url}/auth/github/login`, { redirect: 'manual' });
    const state = new URL(start.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const remote = await fetch(`${app.url}/auth/github/callback?code=mallory&state=${state}`, {
      redirect: 'manual',
      headers: { cookie: `swarmloop_state=${state}`, 'x-forwarded-host': 'panel.example' },
    });
    expect(redirectOf(remote).query).toMatchObject({ error: 'refused', account: 'mallory' });
    rmSync(checkouts, { recursive: true, force: true });
  });

  it('keeps a broken connection on one host from stopping a run on the other', async () => {
    await makeApp();
    await signIn('alice');
    await connections().connect('gitlab', 'alice', { accessToken: 'gl', refreshToken: 'glr', expiresIn: 1 });
    app.clock.advance(10 * 1000);
    await expect(registry().forRun('alice', 'gitlab')).rejects.toThrow(GitAuthError);
    await registry().forRun('alice', 'github');
    await registry().forRun('alice');
    expect((await registry().forRun('alice')).credentials('github').token).toBe('ghu_alice_1');
  });

  it('adds a repository created on a selected-repositories installation, with the token of the person', async () => {
    await makeApp();
    await signIn('alice');
    await connections().addRepository('alice', 'alice/new');
    const put = fake.seen.find((call) => call.method === 'PUT');
    expect(put).toMatchObject({
      path: '/api/v3/user/installations/7/repositories/99',
      authorization: 'Bearer ghu_alice_1',
    });
  });

  it('refuses a clone when there is no token at all, with the reason', async () => {
    const bare = await createTestApp({ env: { GITHUB_BASE_URL: fake.url, SWARMLOOP_TOKEN: TOKEN } });
    try {
      await expect(bare.app.get(RemoteRepositories, { strict: false }).clone('site', null)).rejects.toThrow(
        'GITHUB_TOKEN or GITLAB_TOKEN is missing: Connect GitHub or GitLab',
      );
    } finally {
      await bare.close();
    }
  });

  it('a run that lost its token waits with GIT_AUTH and goes on by itself after the person reconnects', async () => {
    await app.close();
    let failing = true;
    app = await createTestApp({
      env: {
        ...FAKE_MODEL_KEY,
        GITHUB_BASE_URL: fake.url,
        SWARMLOOP_ALLOW: 'github:alice',
        SWARMLOOP_TOKEN: TOKEN,
      },
      runner: {
        steps: [],
        run: (step: string) =>
          failing && step === 'prepare' ? Promise.reject(new GitAuthError('Reconnect GitHub')) : Promise.resolve(),
      },
    });
    await makeApp();
    const cookie = await signIn('alice');
    const headers = { cookie, 'content-type': 'application/json' };
    const created = await fetch(`${app.url}/runs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ key: 'proj-9', prompt: 'Ship it', projects: ['demo'] }),
    });
    expect(created.status).toBeLessThan(300);
    await app.settled();
    const stateOf = async () =>
      (await (await fetch(`${app.url}/runs/proj-9`, { headers: { cookie } })).json()) as {
        state: string;
        stateReason: { code: string; message: string } | null;
      };
    expect(await stateOf()).toMatchObject({
      state: 'waiting',
      stateReason: { code: 'GIT_AUTH', message: expect.stringContaining('Reconnect GitHub') },
    });

    failing = false;
    await app.app.get(Reconciler).resumeWaits();
    await app.settled();
    // The run left its GIT_AUTH wait. Its implement has no steps here, so the planner of the failed run passes it on.
    expect((await stateOf()).stateReason?.code).not.toBe('GIT_AUTH');
  });

  it('keeps every token and secret out of every stored file and table of a fixture run', async () => {
    await makeApp();
    const alice = await signIn('alice');
    await signIn('bob');
    await fetch(`${app.url}/runs`, {
      method: 'POST',
      headers: { cookie: alice, 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'proj-1', prompt: 'Ship it', projects: ['demo'] }),
    });
    await app.settled();
    await (await registry().forRun('alice', 'github')).byName('github').readCurrentUser();

    const secrets = [...new Set(fake.secrets)];
    const files = filesUnder(app.root).filter((file) => !file.endsWith('.env') && !file.endsWith('/data/secret'));
    for (const file of files) {
      const bytes = readFileSync(file);
      for (const secret of secrets) {
        expect([file, bytes.includes(secret)]).toEqual([file, false]);
      }
    }
    const db = app.app.get(DataSource);
    for (const name of await tableNames(db)) {
      const dump = JSON.stringify(await db.query(`SELECT * FROM "${name}"`));
      for (const secret of secrets) {
        expect([name, dump.includes(secret)]).toEqual([name, false]);
      }
    }
    const [stored] = await db.query<Record<string, string>[]>(`SELECT * FROM connections WHERE login = 'alice'`);
    const box = new SecretBox(secretKey(app.root, ''));
    expect(box.open(stored.access_token)).toMatch(/^ghu_alice_/);
    expect(box.open(stored.refresh_token)).toMatch(/^ghr_alice_/);
  });
});

describe('connect GitLab', () => {
  it('stores the OAuth application, asks for read_user api write_repository and keeps the tokens of the person', async () => {
    const fake = await startFakeHosts();
    const app = await createTestApp({
      env: { GITLAB_BASE_URL: fake.url, SWARMLOOP_ALLOW: 'gitlab:carol', SWARMLOOP_TOKEN: TOKEN },
    });
    try {
      const saved = await fetch(`${app.url}/auth/gitlab/application`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientId: 'gl-id', clientSecret: 'gl-secret' }),
      });
      expect(saved.status).toBeLessThan(300);
      const start = await fetch(`${app.url}/auth/gitlab/login`, { redirect: 'manual' });
      const target = new URL(start.headers.get('location') ?? '');
      expect(target.searchParams.get('scope')).toBe('read_user api write_repository');
      const state = target.searchParams.get('state') ?? '';
      const callback = await fetch(`${app.url}/auth/gitlab/callback?code=carol&state=${state}`, {
        redirect: 'manual',
        headers: { cookie: `swarmloop_state=${state}` },
      });
      expect(callback.status).toBe(302);
      const host = (await app.app.get(CodeHostRegistry).forRun('carol', 'gitlab')).byName('gitlab');
      await host.readCurrentUser();
      expect(fake.seen[fake.seen.length - 1]).toMatchObject({ authorization: 'Bearer ghu_carol_1' });
      const [row] = await app.app.get(DataSource).query<Record<string, string>[]>(`SELECT * FROM host_apps`);
      expect(row.client_secret).not.toBe('gl-secret');
    } finally {
      await app.close();
      await fake.stop();
    }
  });

  it('lets the maker or an admin replace a stored application, and lists the connections it issued', async () => {
    const fake = await startFakeHosts();
    const app = await createTestApp({
      env: { GITLAB_BASE_URL: fake.url, SWARMLOOP_ALLOW: 'gitlab:carol', SWARMLOOP_TOKEN: TOKEN },
    });
    try {
      await fetch(`${app.url}/auth/gitlab/application`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientId: 'gl-id', clientSecret: 'gl-secret' }),
      });
      const service = app.app.get(ConnectionsService);
      await service.connect('gitlab', 'carol', { accessToken: 'access-c', refreshToken: 'refresh-c' });
      await service.connect('gitlab', 'ann', { accessToken: 'glpat-ann', refreshToken: '' });
      const gitlab = async (headers: Record<string, string>) =>
        ((await (await fetch(`${app.url}/connections`, { headers })).json()) as ConnectionsView).connections.find(
          (view) => view.host === 'gitlab',
        );
      expect(await gitlab(app.auth)).toMatchObject({ mayReplace: true, connected: ['carol'] });
      expect(await gitlab(await app.personToken('mia'))).toMatchObject({ mayReplace: false, connected: [] });
      await service.disconnectGrants('gitlab');
      expect(await service.loginsOn('gitlab')).toEqual(['ann']);
    } finally {
      await app.close();
      await fake.stop();
    }
  });
});

describe('healthyAmong', () => {
  it('names the people connected with no broken connection, in one grouped count for any number of logins', async () => {
    const app = await createTestApp({ env: { SWARMLOOP_TOKEN: TOKEN } });
    try {
      const source = app.app.get(DataSource);
      const row = (host: string, login: string, status: 'ok' | 'broken') =>
        Object.assign(new ConnectionEntity(), {
          id: `${host}:${login}`,
          host,
          login,
          accessToken: 't',
          refreshToken: '',
          expiresAt: null,
          refreshedAt: null,
          status,
          installationId: null,
          selection: null,
        });
      await source
        .getRepository(ConnectionEntity)
        .save([
          row('github', 'ann', 'ok'),
          row('gitlab', 'ann', 'ok'),
          row('github', 'bob', 'ok'),
          row('gitlab', 'bob', 'broken'),
          row('github', 'cy', 'broken'),
        ]);
      const service = app.app.get(ConnectionsService);
      const one = await measureStatements(source, () => service.healthyAmong(['ann']));
      const many = await measureStatements(source, () => service.healthyAmong(['ann', 'bob', 'cy', 'dee']));
      expect([...one.result]).toEqual(['ann']);
      expect([...many.result]).toEqual(['ann']);
      expect(one.counted).toHaveLength(1);
      expect(many.counted).toHaveLength(1);
      expect((await measureStatements(source, () => service.healthyAmong([]))).counted).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules') return [];
    return statSync(path).isDirectory() ? filesUnder(path) : existsSync(path) ? [path] : [];
  });
}
