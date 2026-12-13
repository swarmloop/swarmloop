import 'reflect-metadata';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { boot, git, repoWithMain } from '../../steps/prepare/prepare.step.spec-helpers';
import { Housekeeping } from './housekeeping';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { RunEntity } from '../../history/entities';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { AttachmentStore } from '../../history/files/attachment-store';
import { uploadsDir } from '../../history/files/run-paths';
import { RunRetention } from './run-retention';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { StoredModels } from '../../agent/models/stored-models';
import { RemoteRepositories } from '../../steps/prepare/remote-repositories.service';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { RuntimeModelsRepository } from '../../history/catalogs/runtime-models.repository';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { ageRun, leaveFiles, makeWorld, type World } from '../lifecycle/workspace.spec-helpers';

describe('Housekeeping startup', () => {
  let world: World;

  afterEach(async () => {
    await world.app.close();
  });

  it('prunes a registration whose worktree is missing, even a locked one, and keeps the live ones', async () => {
    world = await makeWorld('PROJ-1');
    const gone = join(world.swarm, 'worktrees', 'PROJ-1', 'gone');
    git(world.clone, ['worktree', 'add', '--detach', gone, 'HEAD']);
    git(world.clone, ['worktree', 'lock', '--reason', 'swarmloop run PROJ-1', gone]);
    renameSync(gone, `${gone}-away`);

    await world.app.get(Housekeeping).startup();

    const listed = git(world.clone, ['worktree', 'list', '--porcelain']);
    expect(listed).not.toContain(`worktree ${gone}\n`);
    expect(listed).toContain(`worktree ${world.worktree}`);
  });

  it('locks a live registration that is unlocked, so a host prune leaves it alone', async () => {
    world = await makeWorld('PROJ-2');
    git(world.clone, ['worktree', 'unlock', world.worktree]);

    await world.app.get(Housekeeping).startup();

    expect(git(world.clone, ['worktree', 'list', '--porcelain'])).toContain('locked swarmloop run PROJ-2');
  });

  it('applies retention to the runs that finished before, once', async () => {
    world = await makeWorld('PROJ-3');
    await ageRun(world.app, 'PROJ-3', 'done', 10);

    await world.app.get(Housekeeping).startup();

    expect(existsSync(world.worktree)).toBe(false);
    expect(existsSync(join(world.swarm, 'data', 'retention-catch-up'))).toBe(true);
  });

  it('does not repeat the catch-up on the next start', async () => {
    world = await makeWorld('PROJ-4');
    await world.app.get(Housekeeping).startup();
    await ageRun(world.app, 'PROJ-4', 'done', 10);

    await world.app.get(Housekeeping).startup();

    expect(existsSync(world.worktree)).toBe(true);
  });

  it('applies retention at a start a day or more after the last time, and not at a start within a day', async () => {
    world = await makeWorld('PROJ-6');
    const files = leaveFiles(world.swarm, 'PROJ-6');
    await ageRun(world.app, 'PROJ-6', 'done', 10);
    const marker = join(world.swarm, 'data', 'retention-catch-up');
    const lastRun = (hours: number) =>
      writeFileSync(marker, `${new Date(Date.now() - hours * 3_600_000).toISOString()}\n`);

    lastRun(1);
    await world.app.get(Housekeeping).startup();
    expect(existsSync(files.output)).toBe(true);

    lastRun(25);
    await world.app.get(Housekeeping).startup();
    expect(existsSync(files.output)).toBe(false);
    expect(Date.now() - Date.parse(readFileSync(marker, 'utf8').trim())).toBeLessThan(3_600_000);
  });

  it('removes the staged uploads that are more than a day old at startup', async () => {
    world = await makeWorld('PROJ-7');
    const staged = await world.app.get(AttachmentStore).stage('old.txt', Buffer.from('x'));
    const folder = join(uploadsDir(world.app.get(AppConfig)), staged.id);
    await world.app.get(Housekeeping).startup();
    expect(existsSync(folder)).toBe(true);

    jest.spyOn(world.app.get(Clock), 'now').mockReturnValue(Date.now() + 2 * 86_400_000);
    await world.app.get(Housekeeping).startup();

    expect(existsSync(folder)).toBe(false);
  });
});

describe('Housekeeping startup checkouts log', () => {
  let app: TestingModule | undefined;
  let parent: string;
  let swarm: string;
  let lines: string[];
  let warnings: string[];

  beforeEach(() => {
    parent = mkdtempSync(join(tmpdir(), 'swarmloop-checkouts-'));
    swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    lines = [];
    warnings = [];
    jest.spyOn(Logger.prototype, 'log').mockImplementation((message: unknown) => void lines.push(String(message)));
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => void warnings.push(String(message)));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app?.close();
    app = undefined;
  });

  async function start(checkoutsRoot: string, repos = ''): Promise<void> {
    app = await boot(swarm, checkoutsRoot, {}, repos);
    await app.get(Housekeeping).startup();
  }

  it('logs the folder and the allowed projects, sorted', async () => {
    repoWithMain(parent, 'zeta');
    repoWithMain(parent, 'alpha');
    await start('..');
    expect(lines).toContain(`checkouts in ${parent}: alpha, zeta`);
  });

  it('logs only the projects SWARMLOOP_REPOS allows', async () => {
    repoWithMain(parent, 'alpha');
    repoWithMain(parent, 'zeta');
    await start('..', 'zeta');
    expect(lines).toContain(`checkouts in ${parent}: zeta`);
  });

  it('logs none when the folder holds no git project', async () => {
    await start('..');
    expect(lines).toContain(`checkouts in ${parent}: none`);
  });

  it('warns naming a missing folder and still goes on to the tidy of registrations', async () => {
    const missing = join(parent, 'nowhere');
    await start(missing);
    expect(warnings.some((warning) => warning.includes(missing))).toBe(true);
    expect(warnings.some((warning) => warning.startsWith('worktree registrations were not tidied'))).toBe(true);
  });

  it('logs also when the retention catch-up marker exists', async () => {
    mkdirSync(join(swarm, 'data'));
    writeFileSync(join(swarm, 'data', 'retention-catch-up'), 'done\n');
    repoWithMain(parent, 'alpha');
    await start('..');
    expect(lines).toContain(`checkouts in ${parent}: alpha`);
  });
});

describe('Housekeeping schedule', () => {
  let world: World;

  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    await world.app.close();
  });

  it('frees a run that turned merged on the next scheduled pass', async () => {
    world = await makeWorld('PROJ-5');
    await ageRun(world.app, 'PROJ-5', 'done', 0);
    const table = world.app.get<Repository<RunEntity>>(getRepositoryToken(RunEntity));
    await table.update({ key: 'PROJ-5' }, { state: 'done', mergeOutcome: JSON.stringify({ merged: {} }) });
    const freeSettled = jest.spyOn(world.app.get(RunRetention), 'freeSettled');
    const housekeeping = world.app.get(Housekeeping);
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });

    housekeeping.schedule();
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    await freeSettled.mock.results[0].value;

    expect(existsSync(world.worktree)).toBe(false);
    housekeeping.onModuleDestroy();
  });

  it('removes the files of an old run once a day and not on the pass of every few minutes', async () => {
    world = await makeWorld('PROJ-8');
    const files = leaveFiles(world.swarm, 'PROJ-8');
    await ageRun(world.app, 'PROJ-8', 'done', 10);
    const retention = world.app.get(RunRetention);
    const freeSettled = jest.spyOn(retention, 'freeSettled');
    const apply = jest.spyOn(retention, 'apply');
    const housekeeping = world.app.get(Housekeeping);
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });

    housekeeping.schedule();
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    await freeSettled.mock.results[0].value;
    expect(apply).not.toHaveBeenCalled();
    expect(existsSync(files.output)).toBe(true);

    await jest.advanceTimersByTimeAsync(86_400_000 - 5 * 60_000);
    await Promise.all([...freeSettled.mock.results, ...apply.mock.results].map((result) => result.value));
    expect(existsSync(files.output)).toBe(false);
    housekeeping.onModuleDestroy();
  });

  it('starts one timer for the daily work and one for the workspaces, and stop clears both', async () => {
    world = await makeWorld('PROJ-7');
    const housekeeping = world.app.get(Housekeeping);
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });

    housekeeping.schedule();
    expect(jest.getTimerCount()).toBe(2);

    housekeeping.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
  });
});

const PRICE_PAGE = `
| Model | Provider | Input | Cache write | Cache read | Output |
| --- | --- | --- | --- | --- | --- |
| Grok 4.7 | Cursor | $2 | - | $0.5 | $6 |
`;

describe('Housekeeping refreshes', () => {
  let app: TestingModule;
  let parent: string;
  let fetches: number;
  let hostCalls: number;
  let hostDown: boolean;
  let pageDown: boolean;

  beforeEach(async () => {
    parent = mkdtempSync(join(tmpdir(), 'swarmloop-refreshes-'));
    const swarm = join(parent, 'swarm');
    mkdirSync(swarm);
    const clone = repoWithMain(parent, 'demo');
    git(clone, ['remote', 'set-url', 'origin', 'https://github.com/acme/demo.git']);
    app = await boot(swarm, '..', { githubToken: 'token', github: 'https://github.com' });
    fetches = 0;
    hostCalls = 0;
    hostDown = false;
    pageDown = false;
    jest.spyOn(global, 'fetch').mockImplementation(() => {
      fetches += 1;
      return Promise.resolve(pageDown ? new Response('', { status: 500 }) : new Response(PRICE_PAGE, { status: 200 }));
    });
    const repositories = [
      { host: 'github', owner: 'acme', name: 'demo', visibility: 'private', defaultBranch: 'main' },
      { host: 'github', owner: 'acme', name: 'other', visibility: 'private', defaultBranch: 'main' },
    ];
    const fake = {
      listRepositories: () => {
        hostCalls += 1;
        return hostDown ? Promise.reject(new Error('host down')) : Promise.resolve({ repositories, more: false });
      },
      listOwners: () => Promise.resolve({ owners: [] }),
    };
    const registry = app.get(CodeHostRegistry);
    const forRun = registry.forRun.bind(registry);
    jest.spyOn(registry, 'forRun').mockImplementation(async (...args) => {
      const hosts = await forRun(...args);
      jest.spyOn(hosts, 'byName').mockReturnValue(fake as never);
      return hosts;
    });
  });

  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    runtimeFor('cursor').useModelList('');
    await app.close();
  });

  it('a first start fills the rows and the origin, and then everything answers with no fetch and no host call', async () => {
    const housekeeping = app.get(Housekeeping);

    await housekeeping.prepare();
    await housekeeping.startup();

    expect(await app.get(CheckoutRepository).originOf('demo')).toBe('https://github.com/acme/demo.git');
    expect(await app.get(RuntimeModelsRepository).find('cursor')).toMatchObject({ failure: null });
    fetches = 0;
    hostCalls = 0;
    hostDown = true;
    pageDown = true;
    expect(Object.keys(await app.get(StoredModels).prices('cursor'))).toContain('grok-4.7');
    const view = await app.get(RemoteRepositories).cachedList(null);
    expect(view.repositories.map((entry) => [entry.name, entry.cloned])).toEqual([
      ['demo', true],
      ['other', false],
    ]);
    expect([fetches, hostCalls]).toEqual([0, 0]);
  });

  it('a failing daily pass stores the failure, and a pass within a day makes no call', async () => {
    const housekeeping = app.get(Housekeeping);
    await housekeeping.prepare();
    await housekeeping.startup();
    hostDown = true;
    pageDown = true;
    fetches = 0;
    hostCalls = 0;
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const clock = app.get(Clock);
    jest.spyOn(clock, 'now').mockReturnValue(Date.now() + 2 * 86_400_000);
    jest.spyOn(clock, 'iso').mockReturnValue(new Date(Date.now() + 2 * 86_400_000).toISOString());

    housekeeping.schedule();
    await jest.advanceTimersByTimeAsync(86_400_000);
    await jest.advanceTimersByTimeAsync(0);

    expect(await app.get(RuntimeModelsRepository).find('cursor')).toMatchObject({ failure: expect.any(String) });
    expect(fetches).toBeGreaterThan(0);
    expect(hostCalls).toBeGreaterThan(0);
    const view = await app.get(RemoteRepositories).cachedList(null);
    expect(view.error).toContain('host down');
    fetches = 0;
    hostCalls = 0;

    await housekeeping.startup();

    expect([fetches, hostCalls]).toEqual([0, 0]);
    housekeeping.onModuleDestroy();
  });
});
