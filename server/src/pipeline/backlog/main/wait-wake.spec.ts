import { DataSource } from 'typeorm';
import { nextTryAt } from '../../../contract/states/waits';
import { REASON } from '../../../contract/reasons/reason-words';
import { ENVIRONMENT_BUILD, type EnvironmentBuildFailure } from '../../../contract/states/environment-build';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { HOST_RETRY_MS } from '../../../integrations/http';
import { storedState } from '../../../history/run-state';
import { measureStatements } from '../../../testing/query-count.spec-helpers';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { backlogHarness } from './backlog.spec-helpers';
import { MAIN_BUILD_RETRY_MS } from './environment-try';

type Harness = Awaited<ReturnType<typeof backlogHarness>>;

async function withHarness(body: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await backlogHarness(3);
  try {
    await body(harness);
  } finally {
    await harness.scheduler().onModuleDestroy();
    await harness.db.close();
  }
}

const HELD = { code: REASON.waitsForMain, message: 'waits for a green main of web' };

/** A backlog whose task `a` has a run that waits for a green main. Returns the run's key. */
async function waitingRun(h: Harness, options: { paused?: boolean; repositories?: string[]; fixesMain?: string } = {}) {
  const { repositories = ['web'], fixesMain, ...backlogOptions } = options;
  h.setMain('web', 'red');
  const backlog = await h.seedBacklog('one', { owner: 'ada', repositories, ...backlogOptions });
  const key = 'a-run';
  await storeRun(h.runs, h.runs.newWaitingRun(key, null, 'ada'));
  await h.seedTask(backlog.id as number, 'a', { runKey: key, repositories, ...(fixesMain ? { fixesMain } : {}) });
  await h.moveRun(key, { status: 'waiting', currentStep: 'implement', reason: HELD });
  return { key, backlogId: backlog.id as number };
}

const rebases = (h: Harness) => h.accepts.filter((sent) => sent.type === 'rebase');
const runOf = async (h: Harness, key: string) =>
  (await h.runs.findRun(key)) as NonNullable<Awaited<ReturnType<Harness['runs']['findRun']>>>;
const sinceOf = async (h: Harness, key: string) => storedState(await runOf(h, key)).reason?.since;
const messageOf = async (h: Harness, key: string) => storedState(await runOf(h, key)).reason?.message;

describe('MainWaitWake', () => {
  it('keeps the run waiting while its fix task is not merged, and wakes it once the fix merged while main still reads red', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await waitingRun(h);
      const fix = await h.seedTask(backlogId, 'fix', { fixesMain: 'web', status: 'waiting' });
      await h.tick();
      expect(rebases(h)).toEqual([]);
      expect(await messageOf(h, key)).toBe('waits for fix, which fixes the main of web');

      await h.backlogs.saveTask({ ...fix, status: 'merged' });
      const head = h.fake.headOf('acme/web');
      await h.tick();
      const since = await sinceOf(h, key);
      expect(rebases(h)).toEqual([{ type: 'rebase', key, idempotencyKey: `main-wait-${key}-${since}-web@${head}` }]);
      await h.tick();
      expect(rebases(h)).toHaveLength(1);
    }));

  it('wakes the run once its fix task merged while main is pending, with no pipeline on its head yet', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await waitingRun(h);
      const fix = await h.seedTask(backlogId, 'fix', { fixesMain: 'web', status: 'waiting' });
      await h.tick();
      expect(rebases(h)).toEqual([]);

      await h.backlogs.saveTask({ ...fix, status: 'merged' });
      h.setMain('web', 'no-pipeline');
      await h.tick();
      expect(rebases(h).map((sent) => sent.key)).toEqual([key]);
    }));

  it('writes the waiting run once per try during a code host outage, with the next try unchanged between passes', () =>
    withHarness(async (h) => {
      const { key } = await waitingRun(h);
      h.fake.hostDown(() => nextTryAt(h.db.clock.now(), HOST_RETRY_MS));
      await h.tick();
      const seen = async () => {
        const run = (await h.runs.findRun(key))!;
        return { revision: run.revision, updatedAt: run.updatedAt, reason: storedState(run).reason };
      };
      const first = await seen();
      expect(first.reason?.message).toContain('next try at');
      for (let pass = 0; pass < 3; pass += 1) {
        h.db.clock.advance(30_000);
        await h.tick();
        expect(await seen()).toEqual(first);
      }
      h.db.clock.advance(HOST_RETRY_MS);
      await h.tick();
      const next = await seen();
      expect(next.revision).toBeGreaterThan(first.revision);
      expect(next.reason?.message).not.toBe(first.reason?.message);
      h.db.clock.advance(30_000);
      await h.tick();
      expect(await seen()).toEqual(next);
    }));

  it('refreshes the words when the task waits for another reason', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await waitingRun(h);
      await h.seedTask(backlogId, 'fix', { fixesMain: 'web', status: 'waiting' });
      await h.tick();
      expect(await messageOf(h, key)).toBe('waits for fix, which fixes the main of web');
      expect(rebases(h)).toEqual([]);
    }));

  it('words the wait for the repository that is not green, not for one that is', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await waitingRun(h, { repositories: ['api', 'web'] });
      h.setMain('api');
      await h.seedTask(backlogId, 'fix', { fixesMain: 'web', status: 'waiting', repositories: ['web'] });
      await h.tick();
      expect(await messageOf(h, key)).toBe('waits for fix, which fixes the main of web');
      expect(rebases(h)).toEqual([]);
    }));

  it('sends one rebase keyed by the heads when no fix task holds the run, and never the same one twice', () =>
    withHarness(async (h) => {
      const { key } = await waitingRun(h);
      const head = h.fake.headOf('acme/web');
      await h.tick();
      const since = await sinceOf(h, key);
      expect(rebases(h)).toEqual([{ type: 'rebase', key, idempotencyKey: `main-wait-${key}-${since}-web@${head}` }]);
      await h.tick();
      expect(rebases(h)).toHaveLength(1);
    }));

  it('keys the wake on the head of main, not on the pending mark a merge of the same tick leaves', () =>
    withHarness(async (h) => {
      const { key } = await waitingRun(h);
      h.setMain('web', 'no-pipeline');
      const head = h.fake.headOf('acme/web');
      await h.mainWake.run(await h.passState(), new Map([['web', { state: 'pending' }]]));
      const since = await sinceOf(h, key);
      expect(rebases(h)).toEqual([{ type: 'rebase', key, idempotencyKey: `main-wait-${key}-${since}-web@${head}` }]);
    }));

  it('sends the rebase when one repository turns green and the other has no CI', () =>
    withHarness(async (h) => {
      const { key } = await waitingRun(h, { repositories: ['api', 'docs'] });
      h.setMain('docs', 'no-ci');
      h.setMain('api');
      await h.tick();
      expect(rebases(h).map((sent) => sent.key)).toEqual([key]);
    }));

  it('does not ask the main that the waiting task itself fixes', () =>
    withHarness(async (h) => {
      const { key } = await waitingRun(h, { repositories: ['api', 'docs'], fixesMain: 'api' });
      h.setMain('api', 'red');
      h.setMain('docs');
      await h.tick();
      expect(rebases(h).map((sent) => sent.key)).toEqual([key]);
    }));

  it('sends it also when the run already holds those heads', () =>
    withHarness(async (h) => {
      const { key } = await waitingRun(h);
      h.epics.held.add(`web@${h.fake.headOf('acme/web')}`);
      h.setMain('web');
      await h.tick();
      expect(rebases(h).map((sent) => sent.key)).toEqual([key]);
    }));

  it('gives the planner the refused event for a refused try, keeps the wait and tries the next head', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await waitingRun(h);
      h.setMain('web');
      h.endCommandsAs('failed', JSON.stringify({ error: { message: 'demo rebase failed: boom' } }));
      await h.tick();
      await h.tick();
      expect(rebases(h)).toHaveLength(1);
      const events = (await h.backlogs.events(backlogId, 50)).filter((event) => event.kind === 'rebase-refused');
      expect(events).toHaveLength(1);
      expect(await messageOf(h, key)).toBe('waits for a green main of web');
      h.fake.setHead('acme/web', 'acme/web-head-1');
      h.setMain('web');
      await h.tick();
      expect(rebases(h)).toHaveLength(2);
    }));

  const wakes = (h: Harness) => rebases(h).filter((sent) => sent.idempotencyKey?.startsWith('main-wait-'));

  it('leaves a split run to the epic main move', () =>
    withHarness(async (h) => {
      const { key } = await waitingRun(h);
      await h.markSplit(key);
      await h.moveRun(key, { status: 'waiting', currentStep: 'implement', reason: HELD });
      h.setMain('web');
      await h.tick();
      expect(wakes(h)).toEqual([]);
    }));

  it('leaves a part to the main move of its epic', () =>
    withHarness(async (h) => {
      const { key } = await waitingRun(h);
      const epic = (await h.runs.findRun(key)) as NonNullable<Awaited<ReturnType<Harness['runs']['findRun']>>>;
      const part = h.runs.newWaitingRun('a-part', null, 'ada');
      part.parentRunId = epic.id;
      await storeRun(h.runs, part);
      await h.moveRun('a-part', { status: 'waiting', currentStep: 'implement', reason: HELD });
      await h.moveRun(key, { status: 'running', currentStep: 'implement' });
      await h.backlogs.saveTask({ ...(await h.task(1, 'a')), runKey: 'a-part' });
      h.setMain('web');
      await h.tick();
      expect(wakes(h)).toEqual([]);
    }));

  it('leaves a run that does not wait for a green main alone', () =>
    withHarness(async (h) => {
      const { key } = await waitingRun(h);
      await h.moveRun(key, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'ASKS_PLANNER', message: 'x' },
      });
      h.setMain('web');
      await h.tick();
      expect(wakes(h)).toEqual([]);
    }));

  it('leaves the run of a paused backlog alone', () =>
    withHarness(async (h) => {
      await waitingRun(h, { paused: true });
      h.setMain('web');
      await h.tick();
      expect(rebases(h)).toEqual([]);
    }));

  it('wakes no run of a backlog paused after the pass read it', () =>
    withHarness(async (h) => {
      const { key } = await waitingRun(h);
      h.setMain('web');
      const read = await h.passState();
      await h.setPaused('one', true);
      await h.mainWake.run(read, new Map());
      expect(rebases(h)).toEqual([]);
      expect(await messageOf(h, key)).toBe('waits for a green main of web');
    }));

  it('writes no new words on a run of a backlog paused after the pass read it', () =>
    withHarness(async (h) => {
      const { key } = await waitingRun(h);
      await h.moveRun(key, { status: 'waiting', currentStep: 'implement', reason: { ...HELD, message: 'old words' } });
      const read = await h.passState();
      await h.setPaused('one', true);
      await h.mainWake.run(read, new Map());
      expect(await messageOf(h, key)).toBe('old words');
    }));

  describe('the runs of a pass', () => {
    /** Three runs that wait for main, two in one backlog and one in another, all woken once main is green. */
    async function threeWaiting(h: Harness) {
      const { backlogId } = await waitingRun(h);
      const other = await h.seedBacklog('two', { owner: 'ada', repositories: ['web'] });
      const add = async (id: number, slug: string, key: string) => {
        await storeRun(h.runs, h.runs.newWaitingRun(key, null, 'ada'));
        await h.seedTask(id, slug, { runKey: key, repositories: ['web'] });
        await h.moveRun(key, { status: 'waiting', currentStep: 'implement', reason: HELD });
      };
      await add(backlogId, 'b', 'b-run');
      await add(other.id as number, 'c', 'c-run');
      h.setMain('web');
    }

    const readsOf = (counted: { text: string }[], table: string) =>
      counted.filter(({ text }) => text.includes(`FROM "${table}"`));

    it('reads an idle epic held on a red main once for the epic main move and the main wake of one state', () =>
      withHarness(async (h) => {
        const { key } = await waitingRun(h);
        await h.markSplit(key);
        const read = await h.passState();
        const { counted } = await measureStatements(h.db.app.get(DataSource), async () => {
          await h.epicMoves.run(read, new Map());
          await h.mainWake.run(read, new Map());
        });
        // The epic main move reads the epic's row and routing documents; the wake takes both from the state.
        expect(counted.filter(({ text }) => text.includes('"RunEntity"."key" IN'))).toHaveLength(1);
        expect(counted.filter(({ text }) => text.includes('asked_kind'))).toHaveLength(1);
        expect(rebases(h)).toHaveLength(1);
      }));

    it('reads the rows and the environment builds of the runs it wakes once, and the pause flag only to write', () =>
      withHarness(async (h) => {
        await threeWaiting(h);
        const data = h.db.app.get(DataSource);
        const start = await h.passState();
        const first = await measureStatements(data, () => h.mainWake.run(start, new Map()));
        expect(rebases(h).map((sent) => sent.key)).toEqual(['a-run', 'b-run', 'c-run']);
        expect(readsOf(first.counted, 'backlogs')).toHaveLength(2);
        const read = await h.passState();
        const again = await measureStatements(data, () => h.mainWake.run(read, new Map()));
        expect(rebases(h)).toHaveLength(3);
        expect(readsOf(again.counted, 'runs')).toHaveLength(1);
        expect(readsOf(again.counted, 'documents')).toHaveLength(1);
        expect(readsOf(again.counted, 'backlogs')).toEqual([]);
      }));
  });

  describe('a started run whose task depends on a task that is not settled', () => {
    /** A backlog with a green main, and the started task `s` whose run is working at implement. */
    async function startedRun(h: Harness) {
      h.setMain('web');
      const backlog = await h.seedBacklog('one', { owner: 'ada', repositories: ['web'] });
      const id = backlog.id as number;
      await storeRun(h.runs, h.runs.newWaitingRun('s-run', null, 'ada'));
      await h.seedTask(id, 's', { runKey: 's-run' });
      await h.moveRun('s-run', { status: 'running', currentStep: 'implement' });
      return id;
    }

    it('is held through the plain rebase: added, held, kept while the task runs, sent one rebase once it merges', () =>
      withHarness(async (h) => {
        const id = await startedRun(h);
        const fix = await h.seedTask(id, 'fix');
        await h.actions.changeTask('ada', 'one', 's', { depends: ['fix'] });
        expect((await h.task(id, 's')).depends).toEqual(['fix']);

        expect(await h.hold.holdOnDependency('s-run')).toBe('waiting for fix');
        expect(storedState(await runOf(h, 's-run'))).toMatchObject({
          state: 'waiting',
          reason: { code: REASON.waitsForMain, message: 'waiting for fix' },
        });
        await h.tick();
        expect(rebases(h)).toEqual([]);
        expect(await messageOf(h, 's-run')).toBe('waiting for fix');

        await h.backlogs.saveTask({ ...fix, status: 'merged' });
        h.fake.setHead('acme/web', 'acme/web-head-1');
        h.setMain('web');
        await h.tick();
        const since = await sinceOf(h, 's-run');
        expect(rebases(h)).toEqual([
          { type: 'rebase', key: 's-run', idempotencyKey: `main-wait-s-run-${since}-web@acme/web-head-1` },
        ]);
        await h.tick();
        expect(rebases(h)).toHaveLength(1);
      }));

    it('is woken once the task is skipped on unchanged heads, and again when it is held anew', () =>
      withHarness(async (h) => {
        const id = await startedRun(h);
        const wait = async (slug: string) => {
          const task = await h.seedTask(id, slug);
          const held = (await h.task(id, 's')).depends;
          await h.actions.changeTask('ada', 'one', 's', { depends: [...held, slug] });
          await h.hold.holdOnDependency('s-run');
          await h.tick();
          await h.backlogs.saveTask({ ...task, status: 'skipped' });
          await h.tick();
        };
        await wait('fix');
        expect(rebases(h)).toHaveLength(1);
        await h.moveRun('s-run', { status: 'running', currentStep: 'implement' });
        h.db.clock.advance(60_000);
        await wait('later');
        expect(new Set(rebases(h).map((sent) => sent.idempotencyKey)).size).toBe(2);
      }));

    it('sends one rebase once the dependency is taken off, and none for a run that was not held', () =>
      withHarness(async (h) => {
        const id = await startedRun(h);
        await h.seedTask(id, 'fix');
        await h.actions.changeTask('ada', 'one', 's', { depends: ['fix'] });
        await h.hold.holdOnDependency('s-run');
        await h.tick();
        expect(rebases(h)).toEqual([]);

        await h.actions.changeTask('ada', 'one', 's', { depends: [] });
        await h.tick();
        expect(rebases(h)).toHaveLength(1);
        await h.tick();
        expect(rebases(h)).toHaveLength(1);

        await h.moveRun('s-run', { status: 'running', currentStep: 'implement' });
        await h.seedTask(id, 'other');
        await h.actions.changeTask('ada', 'one', 's', { depends: ['other'] });
        await h.actions.changeTask('ada', 'one', 's', { depends: [] });
        await h.tick();
        expect(rebases(h)).toHaveLength(1);
      }));

    it('wakes an epic that the epic main move does not take, once the task merges', () =>
      withHarness(async (h) => {
        const id = await startedRun(h);
        const fix = await h.seedTask(id, 'fix');
        await h.actions.changeTask('ada', 'one', 's', { depends: ['fix'] });
        await h.markSplit('s-run');
        await h.moveRun('s-run', { status: 'running', currentStep: 'code-review' });
        await h.hold.holdOnDependency('s-run');
        await h.tick();
        expect(wakes(h)).toEqual([]);
        await h.backlogs.saveTask({ ...fix, status: 'merged' });
        await h.tick();
        expect(wakes(h)).toHaveLength(1);
      }));
  });

  describe('a run that waits for the environment of its repository', () => {
    const WORDS = {
      code: REASON.waitsForMain,
      message: 'waits for the environment of web to build: .swarmloop/Dockerfile does not build on its base',
    };

    const RUNNING_WORDS =
      'waits for the environment of web to build: .swarmloop/Dockerfile is being tried again on main';

    const FAILURE: EnvironmentBuildFailure = {
      repository: 'web',
      file: '.swarmloop/Dockerfile',
      content: 'abc123',
      output: 'step 2 failed',
    };

    /** The run `a-run` of the task `a` waits again, with the build that broke stored as its document. */
    async function waitsForEnvironment(h: Harness, key: string): Promise<void> {
      await h.moveRun(key, { status: 'waiting', currentStep: 'implement', reason: WORDS });
      const run = (await h.runs.findRun(key)) as NonNullable<Awaited<ReturnType<Harness['runs']['findRun']>>>;
      await h.db.app.get(DocumentRepository).putDocument(run, ENVIRONMENT_BUILD, JSON.stringify(FAILURE));
    }

    /** A started task `a` that waits for the environment of web, and, when `fix` is set, an unstarted task `fix-env` that fixes web's main. */
    async function brokenEnvironment(h: Harness, fix = true) {
      h.setMain('web', 'no-ci');
      const backlog = await h.seedBacklog('one', { owner: 'ada', repositories: ['web'] });
      const key = 'a-run';
      await storeRun(h.runs, h.runs.newWaitingRun(key, null, 'ada'));
      await h.seedTask(backlog.id as number, 'a', { runKey: key });
      await waitsForEnvironment(h, key);
      if (fix) await h.seedTask(backlog.id as number, 'fix-env', { fixesMain: 'web', runNow: true });
      return { key, backlogId: backlog.id as number };
    }

    const retryAtOf = async (h: Harness, key: string) =>
      storedState((await h.runs.findRun(key)) as NonNullable<Awaited<ReturnType<Harness['runs']['findRun']>>>).reason
        ?.retryAt;

    it('starts no try of main and takes no result for a backlog paused after the pass read it', () =>
      withHarness(async (h) => {
        const { key } = await brokenEnvironment(h, false);
        const read = await h.passState();
        await h.setPaused('one', true);
        await h.mainWake.run(read, new Map());
        expect(h.environment.reads).toEqual([]);
        expect(wakes(h)).toEqual([]);
        expect(await messageOf(h, key)).toBe(WORDS.message);
      }));

    it('keeps waiting for the fix task, which starts itself, and is woken once it merged', () =>
      withHarness(async (h) => {
        const { key, backlogId } = await brokenEnvironment(h);
        await h.tick();
        expect(h.started()).toEqual(['fix-env']);
        expect(await messageOf(h, key)).toBe('waits for fix-env, which fixes the main of web');
        expect(wakes(h)).toEqual([]);

        await h.backlogs.saveTask({ ...(await h.task(backlogId, 'fix-env')), status: 'merged' });
        await h.tick();
        expect(wakes(h).map((sent) => sent.key)).toEqual([key]);
      }));

    it('tries main again on its own after an outage, names the next try, and wakes the run once a try builds, with no fix task and no resume', () =>
      withHarness(async (h) => {
        const { key } = await brokenEnvironment(h, false);
        h.environment.builds = false;
        await h.tick();
        const retryAt = nextTryAt(h.db.clock.now(), MAIN_BUILD_RETRY_MS);
        expect(wakes(h)).toEqual([]);
        expect(await retryAtOf(h, key)).toBe(retryAt);
        expect(await messageOf(h, key)).toBe(
          `waits for the environment of web to build: .swarmloop/Dockerfile does not build on main; next try at ${retryAt}`,
        );

        h.db.clock.advance(MAIN_BUILD_RETRY_MS / 2);
        h.environment.builds = true;
        await h.tick();
        expect(h.environment.reads).toEqual(['web']);
        expect(wakes(h)).toEqual([]);

        h.db.clock.advance(MAIN_BUILD_RETRY_MS / 2);
        await h.tick();
        expect(h.environment.reads).toEqual(['web', 'web']);
        expect(wakes(h).map((sent) => sent.key)).toEqual([key]);
        expect(h.accepts.filter((sent) => sent.type !== 'rebase')).toEqual([]);
      }));

    it('keeps waiting when a try does not build, with a later next try each time', () =>
      withHarness(async (h) => {
        const { key } = await brokenEnvironment(h, false);
        h.environment.builds = false;
        await h.tick();
        const first = await retryAtOf(h, key);
        h.db.clock.advance(MAIN_BUILD_RETRY_MS);
        await h.tick();
        const second = await retryAtOf(h, key);
        expect(Date.parse(second as string)).toBeGreaterThan(Date.parse(first as string));
        expect(await messageOf(h, key)).toContain(`next try at ${second}`);
        expect(h.environment.reads).toEqual(['web', 'web']);
        expect(wakes(h)).toEqual([]);
      }));

    it('goes on while a try still runs: the run is left as it is and nothing is sent', () =>
      withHarness(async (h) => {
        const { key } = await brokenEnvironment(h, false);
        h.environment.running = true;
        await h.tick();
        expect(wakes(h)).toEqual([]);
        expect(await retryAtOf(h, key)).toBeUndefined();
        expect(await messageOf(h, key)).toBe(RUNNING_WORDS);
        h.environment.running = false;
        await h.tick();
        expect(wakes(h).map((sent) => sent.key)).toEqual([key]);
      }));

    it('says that main is being tried while a try runs, with no past next try, and names the new next try after it fails', () =>
      withHarness(async (h) => {
        const { key } = await brokenEnvironment(h, false);
        h.environment.builds = false;
        await h.tick();
        const first = await retryAtOf(h, key);

        h.db.clock.advance(MAIN_BUILD_RETRY_MS);
        h.environment.running = true;
        await h.tick();
        expect(await retryAtOf(h, key)).toBeUndefined();
        expect(await messageOf(h, key)).toBe(RUNNING_WORDS);
        expect(await messageOf(h, key)).not.toContain('next try at');
        expect(wakes(h)).toEqual([]);
        const { revision } = (await h.runs.findRun(key))!;
        await h.tick();
        expect((await h.runs.findRun(key))!.revision).toBe(revision);

        h.environment.running = false;
        await h.tick();
        const second = (await retryAtOf(h, key)) as string;
        expect(Date.parse(second)).toBeGreaterThan(Date.parse(first as string));
        expect(Date.parse(second)).toBeGreaterThan(h.db.clock.now());
        expect(await messageOf(h, key)).toBe(
          `waits for the environment of web to build: .swarmloop/Dockerfile does not build on main; next try at ${second}`,
        );
        expect(wakes(h)).toEqual([]);
      }));

    it('tries the build once for the runs of a repository in a pass', () =>
      withHarness(async (h) => {
        const { backlogId } = await brokenEnvironment(h, false);
        await storeRun(h.runs, h.runs.newWaitingRun('b-run', null, 'ada'));
        await h.seedTask(backlogId, 'b', { runKey: 'b-run' });
        await waitsForEnvironment(h, 'b-run');
        h.environment.builds = false;
        await h.tick();
        expect(h.environment.reads).toEqual(['web']);
      }));

    it('wakes a run again when a build it was woken by fails again on the same heads', () =>
      withHarness(async (h) => {
        const { key } = await brokenEnvironment(h, false);
        await h.tick();
        expect(wakes(h)).toHaveLength(1);

        // The woken run runs, and its own build fails again: a new wait begins on the same heads.
        await h.moveRun(key, { status: 'running', currentStep: 'implement' });
        h.db.clock.advance(60_000);
        await waitsForEnvironment(h, key);
        h.environment.builds = false;
        await h.tick();
        expect(wakes(h)).toHaveLength(1);
        h.db.clock.advance(MAIN_BUILD_RETRY_MS);
        h.environment.builds = true;
        await h.tick();
        expect(wakes(h).map((sent) => sent.key)).toEqual([key, key]);
        expect(new Set(wakes(h).map((sent) => sent.idempotencyKey)).size).toBe(2);
      }));
  });
});
