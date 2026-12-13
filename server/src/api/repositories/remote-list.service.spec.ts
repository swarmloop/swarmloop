import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { HostUnavailable } from '../../core/errors/swarmloop-error';
import * as gitModule from '../../git/git';
import type { CodeHost } from '../../integrations/code-host/code-host';
import type { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import type { CommandService } from '../../pipeline/commands/command.service';
import { RemoteRepositories } from '../../steps/prepare/remote-repositories.service';
import { FakeRemoteLists } from '../../testing/fakes/fake-remote-lists';
import { RemoteListService } from './remote-list.service';

const repository = { host: 'github', owner: 'acme', name: 'one', visibility: 'private', defaultBranch: 'main' };

/** A command service that stores the commands and lets the spec run their handlers when it chooses. */
function harness(names = ['github']) {
  const clock = new FakeClock();
  const listRepositories = jest.fn(async () => ({ repositories: [repository], more: false, httpCalls: [] }));
  const host = {
    listRepositories,
    listOwners: async () => ({ owners: [], httpCalls: [] }),
  } as unknown as CodeHost;
  const hosts = {
    forRun: () => Promise.resolve(hosts),
    names,
    byName: () => host,
    credentials: () => ({ token: 't', tokenKey: 'GITHUB_TOKEN' }),
  } as unknown as CodeHostRegistry & { forRun(): Promise<CodeHostRegistry> };
  const lists = new FakeRemoteLists();
  const remote = new RemoteRepositories(
    { env: testEnv({ CHECKOUTS_ROOT: '/nonexistent-checkouts', SWARMLOOP_ROOT: '/nonexistent-root' }) },
    clock,
    hosts,
    {} as never,
    lists as never,
  );
  const accepted: { type: string; scope: string; payload: Record<string, unknown>; options: unknown }[] = [];
  const acceptScoped = jest.fn(
    async (type: string, scope: string, payload: Record<string, unknown>, options: unknown) => {
      accepted.push({ type, scope, payload, options });
      return { id: `command-${accepted.length}` };
    },
  );
  const commands = { acceptScoped } as unknown as CommandService;
  return {
    service: new RemoteListService(remote, commands),
    remote,
    accepted,
    acceptScoped,
    listRepositories,
    lists,
    host,
  };
}

describe('RemoteListService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('answers the stored list with a host and git that fail on any call, and sends no command', async () => {
    const { service, accepted, lists, host } = harness();
    await lists.saveList('', 'github', { repositories: JSON.stringify([repository]), owners: '[]' }, 'now');
    const failing = jest.fn().mockRejectedValue(new Error('called'));
    Object.assign(host, { listRepositories: failing, listOwners: failing });
    jest.spyOn(gitModule, 'git').mockRejectedValue(new Error('git called'));
    expect(await service.view('ann')).toMatchObject({ loading: false, error: null, repositories: [{ name: 'one' }] });
    expect(failing).not.toHaveBeenCalled();
    expect(accepted).toEqual([]);
  });

  it('sends one refresh command per configured host and shows loading until each host is read', async () => {
    const { service, remote, accepted, listRepositories } = harness(['github', 'gitlab']);
    expect(await service.refresh('ann')).toMatchObject({ repositories: [], loading: true });
    expect(accepted.map((command) => [command.type, command.scope, command.payload])).toEqual([
      ['remote-refresh', 'repositories:ann', { host: 'github' }],
      ['remote-refresh', 'repositories:ann', { host: 'gitlab' }],
    ]);
    expect(listRepositories).not.toHaveBeenCalled();
    await remote.refresh('ann', 'github');
    await remote.refresh('ann', 'gitlab');
    expect(await service.view('ann')).toMatchObject({
      loading: false,
      repositories: [{ name: 'one' }, { name: 'one' }],
    });
    expect(listRepositories).toHaveBeenCalledTimes(2);
  });

  it('sends no second command for a host whose refresh is still pending', async () => {
    const { service, accepted } = harness();
    await service.refresh('ann');
    expect(await service.refresh('ann')).toMatchObject({ loading: true });
    expect(accepted).toHaveLength(1);
  });

  it('reads the host once for one refresh', async () => {
    const { service, remote, accepted, listRepositories } = harness();
    await service.refresh('ann');
    await remote.refresh('ann', accepted[0]?.payload.host as 'github');
    expect(listRepositories).toHaveBeenCalledTimes(1);
  });

  it('clears the marks of the failed host and of the hosts not sent yet', async () => {
    const { service, accepted, acceptScoped } = harness(['github', 'gitlab']);
    acceptScoped.mockRejectedValueOnce(new Error('disk full'));
    await expect(service.refresh('ann')).rejects.toThrow('disk full');
    expect(await service.view('ann')).toMatchObject({ loading: false });
    await service.refresh('ann');
    expect(accepted.map((command) => command.payload.host)).toEqual(['github', 'gitlab']);
  });

  it('answers a failed refresh as an error and starts a new one only when asked', async () => {
    const { service, remote, accepted, listRepositories } = harness();
    await service.refresh('ann');
    listRepositories.mockRejectedValueOnce(new HostUnavailable('GitHub', 'is down', '2026-01-01T00:01:00.000Z'));
    await expect(remote.refresh('ann', 'github')).rejects.toThrow('is down');
    expect((await service.view('ann')).error).toContain('is down');
    expect(accepted).toHaveLength(1);
    await service.refresh('ann');
    expect(accepted).toHaveLength(2);
  });

  it('answers a create with the command id, the body defaults and the idempotency key', async () => {
    const { service, accepted } = harness();
    await expect(service.create({ owner: 'acme', name: 'x' }, ' key-1 ', 'ann')).resolves.toEqual({
      commandId: 'command-1',
    });
    expect(accepted[0]).toMatchObject({
      type: 'create-repository',
      scope: 'repositories:ann',
      payload: { owner: 'acme', name: 'x' },
      options: { idempotencyKey: 'key-1', actor: 'ann' },
    });
  });
});
