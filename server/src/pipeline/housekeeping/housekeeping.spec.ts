import 'reflect-metadata';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { boot, git, repoWithMain } from '../../steps/prepare/prepare.step.spec-helpers';
import * as gitModule from '../../git/git';
import { projectGitMounts } from '../../sandbox/mounts/project-git';
import { Housekeeping } from './housekeeping';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { RunEntity } from '../../history/entities';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { backgroundWork } from '../../core/runtime/background-work';
import { AttachmentStore } from '../../history/files/attachment-store';
import { uploadsDir } from '../../history/files/run-paths';
import { RetentionSetting } from '../../history/accounts/retention-setting';
import { RunRetention } from './run-retention';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { StoredModels } from '../../agent/models/stored-models';
import { RemoteRepositories } from '../../steps/prepare/remote-repositories.service';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { RuntimeModelsRepository } from '../../history/catalogs/runtime-models.repository';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { ageRun, leaveFiles, makeWorld, type World } from '../lifecycle/workspace.spec-helpers';

const GIT_CONFIG = /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/;

/**
 * The specs turn git's own `gc.auto` off for every git they start, and git's loose-objects maintenance does nothing
 * when it is off. A later entry of the same key wins: this puts git's default back. Returns what undoes it.
 */
function useGitDefaultUpkeep(): () => void {
  const saved = Object.fromEntries(Object.entries(process.env).filter(([name]) => GIT_CONFIG.test(name)));
  const first = Number(process.env.GIT_CONFIG_COUNT) || 0;
  process.env[`GIT_CONFIG_KEY_${first}`] = 'gc.auto';
  process.env[`GIT_CONFIG_VALUE_${first}`] = '6700';
  process.env.GIT_CONFIG_COUNT = String(first + 1);
  return () => {
    delete process.env[`GIT_CONFIG_KEY_${first}`];
    delete process.env[`GIT_CONFIG_VALUE_${first}`];
    Object.assign(process.env, saved);
  };
}

/**
 * Git's loose-objects maintenance looks at one of the 256 object folders only (`objects/17`) and packs when it holds
 * more than one. These contents put three of the blobs there, so the result is the same on every run.
 */
const LOOSE = 600;

/** The loose objects and the packs of a checkout. */
function objectCounts(clone: string): { loose: number; packs: number } {
  const counts = git(clone, ['count-objects', '-v']);
  const read = (name: string) => Number(new RegExp(`^${name}: (\\d+)$`, 'm').exec(counts)?.[1] ?? NaN);
  return { loose: read('count'), packs: read('packs') };
}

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

  it.each<[Parameters<RetentionSetting['set']>[0], number]>([
    [30, 30],
    [null, 0],
  ])('passes the stored retention %s to the daily pass as %s', async (stored, passed) => {
    world = await makeWorld('PROJ-3');
    await world.app.get(RetentionSetting).set(stored);
    const retention = world.app.get(RunRetention);
    const apply = jest.spyOn(retention, 'apply');
    const removeEnded = jest.spyOn(retention, 'removeEndedCommands');

    await world.app.get(Housekeeping).startup();

    expect(apply).toHaveBeenCalledWith(passed);
    expect(removeEnded).toHaveBeenCalledWith(passed);
  });

  it('keeps a run older than the stored days when it is never', async () => {
    world = await makeWorld('PROJ-3');
    await ageRun(world.app, 'PROJ-3', 'done', 40);
    await world.app.get(RetentionSetting).set(null);

    await world.app.get(Housekeeping).startup();

    expect(existsSync(world.worktree)).toBe(true);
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
    expect(existsSync(files.state)).toBe(true);

    lastRun(25);
    await world.app.get(Housekeeping).startup();
    expect(existsSync(files.state)).toBe(false);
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

describe('Housekeeping packs the checkouts', () => {
  let world: World;
  let restoreUpkeep: () => void;

  beforeEach(() => {
    restoreUpkeep = useGitDefaultUpkeep();
  });

  afterEach(async () => {
    restoreUpkeep();
    await world.app.close();
  });

  function gatherLooseObjects(clone: string, count: number): void {
    mkdirSync(join(clone, 'gathered'), { recursive: true });
    for (let index = 0; index < count; index += 1) {
      writeFileSync(join(clone, 'gathered', `file-${index}.txt`), `loose ${index}\n`);
    }
    git(clone, ['add', '-A']);
  }

  it('packs the loose objects a checkout gathered at startup', async () => {
    world = await makeWorld('PROJ-9');
    gatherLooseObjects(world.clone, LOOSE);
    const before = objectCounts(world.clone);
    expect(before.loose).toBeGreaterThanOrEqual(LOOSE);

    await world.app.get(Housekeeping).startup();
    expect(objectCounts(world.clone).packs).toBe(before.packs + 1);

    // Git's maintenance removes the loose copies of what a pack holds on its next run.
    await world.app.get(Housekeeping).startup();
    expect(objectCounts(world.clone).loose).toBe(0);
  });

  it("lets a container read its worktree's diff through its own metadata before and after the checkout is packed", async () => {
    world = await makeWorld('PROJ-11');
    gatherLooseObjects(world.clone, LOOSE);
    const folder = join(world.swarm, 'data', 'runs', 'PROJ-11', 'agent-state', 'git-metadata');
    const { mounts, owned } = await projectGitMounts(
      [{ hostPath: world.worktree, containerPath: '/work/demo' }],
      folder,
    );
    // What the container sees: the metadata folder, with the checkout's objects mounted over `objects/`.
    const view = join(world.parent, 'view');
    cpSync(owned[0], view, { recursive: true });
    rmSync(join(view, 'objects'), { recursive: true });
    symlinkSync(mounts[1].hostPath, join(view, 'objects'));
    const read = () => ({
      diff: git(world.parent, ['--git-dir', view, 'diff', '--stat', 'main...HEAD']),
      subject: git(world.parent, ['--git-dir', view, 'log', '--format=%s', '-1']),
    });
    const before = read();
    expect(before.diff).toContain('feature.txt');
    expect(before.subject).toBe('feature');
    expect(readdirSync(owned[0]).sort()).toEqual([
      'HEAD',
      'config',
      'index',
      'objects',
      'packed-refs',
      'refs',
      'worktree-link',
    ]);
    expect(readdirSync(join(owned[0], 'objects'))).toEqual([]);

    await world.app.get(Housekeeping).startup();
    await world.app.get(Housekeeping).startup();

    expect(objectCounts(world.clone).loose).toBe(0);
    expect(read()).toEqual(before);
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
  let restoreUpkeep: (() => void) | undefined;

  afterEach(async () => {
    restoreUpkeep?.();
    restoreUpkeep = undefined;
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
    await housekeeping.onModuleDestroy();
  });

  it('packs the loose objects gathered after the start on the next pass of every few minutes', async () => {
    world = await makeWorld('PROJ-12');
    const housekeeping = world.app.get(Housekeeping);
    await housekeeping.startup();
    restoreUpkeep = useGitDefaultUpkeep();
    mkdirSync(join(world.clone, 'gathered'));
    for (let index = 0; index < LOOSE; index += 1) {
      writeFileSync(join(world.clone, 'gathered', `file-${index}.txt`), `loose ${index}\n`);
    }
    git(world.clone, ['add', '-A']);
    const packsBefore = objectCounts(world.clone).packs;
    const actual = gitModule.git;
    const packed = new Promise<void>((resolve) => {
      jest.spyOn(gitModule, 'git').mockImplementation(async (args, env, options) => {
        const output = await actual(args, env, options);
        if (args.includes('maintenance')) {
          resolve();
        }
        return output;
      });
    });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });

    housekeeping.schedule();
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    await packed;

    expect(objectCounts(world.clone).packs).toBe(packsBefore + 1);
    await housekeeping.onModuleDestroy();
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
    expect(existsSync(files.state)).toBe(true);

    await jest.advanceTimersByTimeAsync(86_400_000 - 5 * 60_000);
    await backgroundWork.settled();
    expect(existsSync(files.state)).toBe(false);
    await housekeeping.onModuleDestroy();
  });

  it('starts one timer for the daily work and one for the workspaces, and stop clears both', async () => {
    world = await makeWorld('PROJ-7');
    const housekeeping = world.app.get(Housekeeping);
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });

    housekeeping.schedule();
    expect(jest.getTimerCount()).toBe(2);

    await housekeeping.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('closing waits for a pass a timer started', async () => {
    world = await makeWorld('PROJ-13');
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => (openGate = resolve));
    const freeSettled = jest.spyOn(world.app.get(RunRetention), 'freeSettled').mockImplementation(async () => {
      await gate;
      return [];
    });
    const housekeeping = world.app.get(Housekeeping);
    const { MERGE_WATCH_MIN } = world.app.get(AppConfig).env;
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });

    housekeeping.schedule();
    await jest.advanceTimersByTimeAsync(MERGE_WATCH_MIN * 60_000);
    expect(freeSettled).toHaveBeenCalledTimes(1);
    let closed = false;
    const close = housekeeping.onModuleDestroy().then(() => {
      closed = true;
    });

    expect(closed).toBe(false);
    expect(backgroundWork.left()).toContain('Housekeeping');
    openGate();
    await close;
    await jest.advanceTimersByTimeAsync(MERGE_WATCH_MIN * 60_000);
    expect(freeSettled).toHaveBeenCalledTimes(1);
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
  let hostGate: Promise<void>;

  beforeEach(async () => {
    parent = mkdtempSync(join(tmpdir(), 'swarmloop-refreshes-'));
    hostGate = Promise.resolve();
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
      listRepositories: async () => {
        hostCalls += 1;
        await hostGate;
        if (hostDown) throw new Error('host down');
        return { repositories, more: false };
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
    await backgroundWork.settled();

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

  it('a start does not wait for a slow code host before it ends', async () => {
    const housekeeping = app.get(Housekeeping);
    let release: () => void = () => undefined;
    hostGate = new Promise<void>((resolve) => (release = resolve));

    await housekeeping.startup();

    expect(await app.get(RemoteRepositories).cachedList(null)).toMatchObject({ repositories: [] });
    release();
    await backgroundWork.settled();
    expect((await app.get(RemoteRepositories).cachedList(null)).repositories).toHaveLength(2);
  });

  it('a failing daily pass stores the failure, and a pass within a day makes no call', async () => {
    const housekeeping = app.get(Housekeeping);
    await housekeeping.prepare();
    await housekeeping.startup();
    await backgroundWork.settled();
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
    await backgroundWork.settled();

    expect(await app.get(RuntimeModelsRepository).find('cursor')).toMatchObject({ failure: expect.any(String) });
    expect(fetches).toBeGreaterThan(0);
    expect(hostCalls).toBeGreaterThan(0);
    const view = await app.get(RemoteRepositories).cachedList(null);
    expect(view.error).toContain('host down');
    fetches = 0;
    hostCalls = 0;

    await housekeeping.startup();
    await backgroundWork.settled();

    expect([fetches, hostCalls]).toEqual([0, 0]);
    await housekeeping.onModuleDestroy();
  });
});
