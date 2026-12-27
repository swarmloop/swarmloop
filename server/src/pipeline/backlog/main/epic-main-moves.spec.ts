import { REASON } from '../../../contract/reasons/reason-words';
import { storedState } from '../../../history/run-state';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { inOperation, onOperationEnd } from '../../../core/runtime/operation';
import { DataSource } from 'typeorm';
import type { RunEntity } from '../../../history/entities';
import { measureStatements } from '../../../testing/query-count.spec-helpers';
import { backlogHarness } from './backlog.spec-helpers';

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

const WAITING = { code: 'SUBTASKS_RUNNING', message: 'subtasks run' };

/**
 * A backlog whose one task has a run that became an epic between passes, and a merged fix of main
 * (`fix: false` leaves it out). Returns the epic's run key.
 */
async function epicBetweenPasses(h: Harness, options: { paused?: boolean; fix?: boolean } = {}) {
  h.setMain('web');
  const backlog = await h.seedBacklog('one', { owner: 'ada', repositories: ['web'], ...options });
  const milestone = await h.seedMilestone(backlog.id as number, 1);
  const key = 'a-run';
  await storeRun(h.runs, h.runs.newWaitingRun(key, null, 'ada'));
  await h.seedTask(backlog.id as number, 'a', { milestoneId: milestone.id as number, runKey: key });
  await h.markSplit(key);
  await h.moveRun(key, { status: 'waiting', currentStep: 'implement', reason: WAITING });
  if (options.fix !== false) await h.mergeFix(backlog.id as number, key);
  return { key, backlogId: backlog.id as number };
}

const rebases = (h: Harness) => h.accepts.filter((sent) => sent.type === 'rebase');

describe('EpicMainMoves', () => {
  it('sends one rebase for a green head the epic does not hold, and none for the same head again', () =>
    withHarness(async (h) => {
      const { key } = await epicBetweenPasses(h);
      const head = h.fake.headOf('acme/web');
      await h.tick();
      expect(rebases(h)).toEqual([{ type: 'rebase', key, idempotencyKey: `epic-main-${key}-web@${head}` }]);
      await h.tick();
      expect(rebases(h)).toHaveLength(1);
      h.fake.setHead('acme/web', 'acme/web-head-1');
      h.setMain('web');
      await h.tick();
      expect(rebases(h).map((sent) => sent.idempotencyKey)).toEqual([
        `epic-main-${key}-web@${head}`,
        `epic-main-${key}-web@acme/web-head-1`,
      ]);
    }));

  it('sends nothing for a new green head that carries no merged fix of main', () =>
    withHarness(async (h) => {
      await epicBetweenPasses(h, { fix: false });
      await h.tick();
      expect(rebases(h)).toEqual([]);
    }));

  it('sends nothing for a fix of main the epic already holds', () =>
    withHarness(async (h) => {
      await epicBetweenPasses(h);
      h.epics.held.add('web@fix-sha');
      await h.tick();
      expect(rebases(h)).toEqual([]);
    }));

  it('takes the head of a merged fix the epic lacks, though the fix run was done before the epic was created', () =>
    withHarness(async (h) => {
      const { key } = await epicBetweenPasses(h);
      await h.tick();
      expect(rebases(h).map((sent) => sent.key)).toEqual([key]);
    }));

  it('takes a new head of a main with no CI', () =>
    withHarness(async (h) => {
      const { key } = await epicBetweenPasses(h);
      h.setMain('web', 'no-ci');
      const head = h.fake.headOf('acme/web');
      await h.tick();
      expect(rebases(h)).toEqual([{ type: 'rebase', key, idempotencyKey: `epic-main-${key}-web@${head}` }]);
    }));

  it.each(['red', 'pending'] as const)('does not take a %s head', (style) =>
    withHarness(async (h) => {
      await epicBetweenPasses(h);
      h.setMain('web', style);
      await h.tick();
      expect(rebases(h)).toEqual([]);
    }),
  );

  it('sends nothing for a head the epic holds', () =>
    withHarness(async (h) => {
      await epicBetweenPasses(h);
      h.epics.held.add(`web@${h.fake.headOf('acme/web')}`);
      await h.tick();
      expect(rebases(h)).toEqual([]);
    }));

  it('leaves an epic held for a task it depends on, and moves it once that task merges', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await epicBetweenPasses(h);
      const fix = await h.seedTask(backlogId, 'fix');
      await h.backlogs.saveTask({ ...(await h.task(backlogId, 'a')), depends: ['fix'] });
      await h.tick();
      expect(rebases(h)).toEqual([]);
      await h.backlogs.saveTask({ ...fix, status: 'merged' });
      await h.tick();
      expect(rebases(h)).toEqual([
        { type: 'rebase', key, idempotencyKey: `epic-main-${key}-web@${h.fake.headOf('acme/web')}` },
      ]);
    }));

  it('wakes an epic held on the main wait once its dependency is skipped on a head it already holds, once per wait', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await epicBetweenPasses(h);
      const fix = await h.seedTask(backlogId, 'fix');
      await h.backlogs.saveTask({ ...(await h.task(backlogId, 'a')), depends: ['fix'] });
      await h.moveRun(key, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: REASON.waitsForMain, message: 'waiting for fix' },
      });
      const head = h.fake.headOf('acme/web');
      h.epics.held.add(`web@${head}`);
      await h.tick();
      expect(rebases(h)).toEqual([]);

      await h.backlogs.saveTask({ ...fix, status: 'skipped' });
      await h.tick();
      const since = storedState((await h.runs.findRun(key))!).reason?.since;
      expect(rebases(h)).toEqual([
        { type: 'rebase', key, idempotencyKey: `epic-main-${key}-wait-${since}-web@${head}` },
      ]);
      await h.tick();
      expect(rebases(h)).toHaveLength(1);
    }));

  it('notes the repository it moves an epic onto once the command is sent, and none for a head it already sent', () =>
    withHarness(async (h) => {
      await epicBetweenPasses(h);
      const changed: string[][] = [];
      const stop = onOperationEnd((report) => {
        if (report.name === 'backlog pass') changed.push(report.changed);
      });
      try {
        await inOperation({ kind: 'pass', name: 'backlog pass' }, () => h.tick());
        await inOperation({ kind: 'pass', name: 'backlog pass' }, () => h.tick());
      } finally {
        stop();
      }
      expect(changed[0]).toContain('web');
      expect(changed[1]).not.toContain('web');
    }));

  it.each([
    ['wakes it', true],
    ['moves it onto a new head', false],
  ])(
    'resumes the parts that were blocked when a held epic is taken, and then %s while another part runs',
    (_name, holdsHead) =>
      withHarness(async (h) => {
        const { key, backlogId } = await epicBetweenPasses(h);
        const fix = await h.seedTask(backlogId, 'fix');
        await h.backlogs.saveTask({ ...(await h.task(backlogId, 'a')), depends: ['fix'] });
        await h.seedPart(key, 'a-part', {
          status: 'failed',
          currentStep: 'checks',
          reason: { code: 'CHECK_FAILED', message: 'red' },
        });
        await h.moveRun(key, {
          status: 'waiting',
          currentStep: 'implement',
          reason: { code: REASON.waitsForMain, message: 'waiting for fix' },
        });
        const epic = (await h.runs.findRun(key))!;
        const since = storedState(epic).reason?.since as string;
        await h.blockedParts.record(epic, since, await h.runs.childRuns(epic));
        const head = h.fake.headOf('acme/web');
        if (holdsHead) h.epics.held.add(`web@${head}`);
        await h.tick();
        expect(h.accepts).toEqual([]);

        await h.backlogs.saveTask({ ...fix, status: 'merged' });
        await h.tick();
        expect(h.accepts).toEqual([
          { type: 'resume', key: 'a-part', idempotencyKey: `epic-held-${key}-${since}-a-part` },
        ]);
        await h.seedPart(key, 'b-part', { status: 'running', currentStep: 'implement' });
        await h.tick();
        expect(rebases(h)).toEqual([
          {
            type: 'rebase',
            key,
            idempotencyKey: holdsHead ? `epic-main-${key}-wait-${since}-web@${head}` : `epic-main-${key}-web@${head}`,
          },
        ]);
        expect(h.accepts.filter((sent) => sent.type === 'resume')).toHaveLength(1);
      }),
  );

  it('resumes the recorded blocked parts of a held epic once its dependency is taken off', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await epicBetweenPasses(h);
      await h.seedTask(backlogId, 'fix');
      await h.backlogs.saveTask({ ...(await h.task(backlogId, 'a')), depends: ['fix'] });
      await h.seedPart(key, 'a-part', {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'REBASE_CONFLICT', message: 'conflict' },
      });
      await h.moveRun(key, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: REASON.waitsForMain, message: 'waiting for fix' },
      });
      const epic = (await h.runs.findRun(key))!;
      const since = storedState(epic).reason?.since as string;
      await h.blockedParts.record(epic, since, await h.runs.childRuns(epic));
      h.epics.held.add(`web@${h.fake.headOf('acme/web')}`);
      await h.tick();
      expect(rebases(h)).toEqual([]);

      await h.backlogs.saveTask({ ...(await h.task(backlogId, 'a')), depends: [] });
      await h.tick();
      expect(h.accepts.filter((sent) => sent.type === 'resume').map((sent) => sent.key)).toEqual(['a-part']);
      await h.tick();
      const head = h.fake.headOf('acme/web');
      const woken = (await h.runs.findRun(key))!;
      expect(rebases(h)).toEqual([
        {
          type: 'rebase',
          key,
          idempotencyKey: `epic-main-${key}-wait-${storedState(woken).reason?.since}-web@${head}`,
        },
      ]);
      await h.tick();
      expect(rebases(h)).toHaveLength(1);
    }));

  it('moves a held epic on the next pass when the Resume of a recorded part is refused', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await epicBetweenPasses(h);
      const fix = await h.seedTask(backlogId, 'fix', { status: 'merged' });
      await h.backlogs.saveTask({ ...(await h.task(backlogId, 'a')), depends: [fix.slug] });
      await h.seedPart(key, 'a-part', {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'REBASE_CONFLICT', message: 'conflict' },
      });
      await h.moveRun(key, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: REASON.waitsForMain, message: 'waiting for fix' },
      });
      const epic = (await h.runs.findRun(key))!;
      const since = storedState(epic).reason?.since as string;
      await h.blockedParts.record(epic, since, await h.runs.childRuns(epic));
      h.epics.held.add(`web@${h.fake.headOf('acme/web')}`);

      h.refuseRebase('run is blocked');
      await h.tick();
      h.refuseRebase(null);
      await h.tick();

      expect(rebases(h)).toEqual([
        { type: 'rebase', key, idempotencyKey: `epic-main-${key}-wait-${since}-web@${h.fake.headOf('acme/web')}` },
      ]);
    }));

  it('sends nothing to an epic held while its fix task is not merged, and wakes it once the fix merged while main still reads red', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await epicBetweenPasses(h);
      const fix = await h.seedTask(backlogId, 'fix', { fixesMain: 'web' });
      await h.moveRun(key, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: REASON.waitsForMain, message: 'waits for fix, which fixes the main of web' },
      });
      const head = h.fake.headOf('acme/web');
      h.epics.held.add(`web@${head}`);
      h.setMain('web', 'red');
      await h.tick();
      expect(rebases(h)).toEqual([]);

      await h.backlogs.saveTask({ ...fix, status: 'merged' });
      await h.tick();
      const since = storedState((await h.runs.findRun(key))!).reason?.since;
      expect(rebases(h)).toEqual([
        { type: 'rebase', key, idempotencyKey: `epic-main-${key}-wait-${since}-web@${head}` },
      ]);
    }));

  it('wakes an epic whose part waits on the main wait once the fix merged while main still reads red, keyed by the part wait', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await epicBetweenPasses(h);
      const fix = await h.seedTask(backlogId, 'fix', { fixesMain: 'web' });
      const part = h.runs.newWaitingRun('a-part', null, 'ada');
      part.parentRunId = (await h.runs.findRun(key))!.id;
      await storeRun(h.runs, part);
      await h.moveRun(part.key, {
        status: 'waiting',
        currentStep: 'checks',
        reason: { code: REASON.waitsForMain, message: 'waits for a green main of web' },
      });
      const head = h.fake.headOf('acme/web');
      h.epics.held.add(`web@${head}`);
      h.setMain('web', 'red');
      await h.tick();
      expect(rebases(h)).toEqual([]);

      await h.backlogs.saveTask({ ...fix, status: 'merged' });
      await h.tick();
      const since = storedState((await h.runs.findRun(part.key))!).reason?.since;
      expect(rebases(h)).toEqual([
        { type: 'rebase', key, idempotencyKey: `epic-main-${key}-wait-${since}-web@${head}` },
      ]);
      await h.tick();
      expect(rebases(h)).toHaveLength(1);
    }));

  it("leaves an epic whose part waits for main's environment to the environment try, with no fix task open", () =>
    withHarness(async (h) => {
      const { key } = await epicBetweenPasses(h);
      const part = h.runs.newWaitingRun('a-part', null, 'ada');
      part.parentRunId = (await h.runs.findRun(key))!.id;
      await storeRun(h.runs, part);
      await h.moveRun(part.key, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: REASON.waitsForMain, message: 'waits for the environment of web to build' },
      });
      await h.documents.putDocument(
        part,
        'environment_build',
        JSON.stringify({ repository: 'web', file: 'Dockerfile' }),
      );
      h.epics.held.add(`web@${h.fake.headOf('acme/web')}`);
      h.setMain('web', 'red');
      await h.tick();
      await h.tick();
      expect(rebases(h)).toEqual([]);
    }));

  it('keys the wake of an epic on the head of main, not on the pending mark a merge of the same tick leaves', () =>
    withHarness(async (h) => {
      const { key } = await epicBetweenPasses(h);
      await h.moveRun(key, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: REASON.waitsForMain, message: 'waits for fix, which fixes the main of web' },
      });
      h.setMain('web', 'no-pipeline');
      const head = h.fake.headOf('acme/web');
      h.epics.held.add(`web@${head}`);
      await h.epicMoves.run(await h.passState(), new Map([['web', { state: 'pending' }]]));
      const since = storedState((await h.runs.findRun(key))!).reason?.since;
      expect(rebases(h)).toEqual([
        { type: 'rebase', key, idempotencyKey: `epic-main-${key}-wait-${since}-web@${head}` },
      ]);
    }));

  it('moves the epic that carries a fix of main while a subtask runs', () =>
    withHarness(async (h) => {
      const { key } = await epicBetweenPasses(h);
      await h.seedPart(key, 'a-part', { status: 'running', currentStep: 'implement' });
      await h.tick();
      expect(rebases(h)).toEqual([
        { type: 'rebase', key, idempotencyKey: `epic-main-${key}-web@${h.fake.headOf('acme/web')}` },
      ]);
    }));

  it('takes an epic that a blocked subtask holds', () =>
    withHarness(async (h) => {
      const { key } = await epicBetweenPasses(h);
      await h.moveRun(key, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'SUBTASK_BLOCKED', message: 'a subtask is blocked' },
      });
      await h.tick();
      expect(rebases(h)).toHaveLength(1);
    }));

  it("takes an epic whose pass waits on a part's question", () =>
    withHarness(async (h) => {
      const { key } = await epicBetweenPasses(h);
      const head = h.fake.headOf('acme/web');
      await h.moveRun(key, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'ASKS_PLANNER', message: 'waiting for the backlog planner' },
      });
      await h.tick();
      expect(rebases(h)).toEqual([{ type: 'rebase', key, idempotencyKey: `epic-main-${key}-web@${head}` }]);
    }));

  it('decides two idle epics with one documents statement, and moves only the one it takes', () =>
    withHarness(async (h) => {
      const { key, backlogId } = await epicBetweenPasses(h);
      const asking = {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'ASKS_PLANNER', message: 'asks' },
      } as const;
      await h.moveRun(key, asking);
      await storeRun(h.runs, h.runs.newWaitingRun('b-run', null, 'ada'));
      await h.seedTask(backlogId, 'b', { runKey: 'b-run' });
      await h.markSplit('b-run');
      await h.moveRun('b-run', asking);
      const own = (await h.runs.findRun('b-run')) as RunEntity;
      await h.documents.putDocument(own, 'return', 'fix it');
      await h.documents.putDocument(own, 'epic_round', 'open\n');
      const read = await h.passState();
      const { counted } = await measureStatements(h.db.app.get(DataSource), () => h.epicMoves.run(read, new Map()));
      expect(counted.filter(({ text }) => text.includes('"documents"'))).toHaveLength(1);
      expect(rebases(h).map((sent) => sent.key)).toEqual([key]);
    }));

  it('leaves a running epic alone', () =>
    withHarness(async (h) => {
      const { key } = await epicBetweenPasses(h);
      await h.moveRun(key, { status: 'running', currentStep: 'implement' });
      await h.tick();
      expect(rebases(h)).toEqual([]);
    }));

  it('leaves the epic of a paused backlog alone', () =>
    withHarness(async (h) => {
      await epicBetweenPasses(h, { paused: true });
      await h.tick();
      expect(rebases(h)).toEqual([]);
    }));

  it('moves no epic of a backlog paused after the pass read it', () =>
    withHarness(async (h) => {
      await epicBetweenPasses(h);
      const read = await h.passState();
      await h.setPaused('one', true);
      await h.epicMoves.run(read, new Map());
      expect(rebases(h)).toEqual([]);
    }));

  it('writes one event for a send the server refuses, and goes on', () =>
    withHarness(async (h) => {
      const { backlogId } = await epicBetweenPasses(h);
      h.refuseRebase('a subtask runs');
      await h.tick();
      await h.tick();
      const events = (await h.backlogs.events(backlogId, 50)).filter((event) => event.kind === 'rebase-refused');
      expect(events).toHaveLength(1);
    }));

  it('writes the rebase-refused event for another wait that stored a retryAt', () =>
    withHarness(async (h) => {
      const { backlogId } = await epicBetweenPasses(h);
      const error = {
        message: 'limit',
        code: 'RUNTIME_LIMIT',
        retryAt: new Date(h.db.clock.now() + 60_000).toISOString(),
      };
      h.endCommandsAs('failed', JSON.stringify({ error }));
      await h.tick();
      h.db.clock.advance(120_000);
      await h.tick();
      expect(rebases(h)).toHaveLength(1);
      const events = (await h.backlogs.events(backlogId, 50)).filter((event) => event.kind === 'rebase-refused');
      expect(events).toHaveLength(1);
    }));

  it('writes one event for a move the rebase refused, and sends that head no more', () =>
    withHarness(async (h) => {
      const { backlogId } = await epicBetweenPasses(h);
      h.endCommandsAs('failed', JSON.stringify({ error: { message: 'demo rebase failed: boom' } }));
      await h.tick();
      await h.tick();
      await h.tick();
      expect(rebases(h)).toHaveLength(1);
      const events = (await h.backlogs.events(backlogId, 50)).filter((event) => event.kind === 'rebase-refused');
      expect(events).toHaveLength(1);
    }));

  /** A code host outage's stored failure, ended by `endCommandsAs`, and the one move sent again after its next try. */
  const triesOutageAgainOnce = (stored: Record<string, string>) =>
    withHarness(async (h) => {
      const { key } = await epicBetweenPasses(h);
      const head = h.fake.headOf('acme/web');
      const outage = (minutes: number) =>
        JSON.stringify({
          error: {
            message: 'host did not answer',
            ...stored,
            retryAt: new Date(h.db.clock.now() + minutes * 60_000).toISOString(),
          },
        });
      h.endCommandsAs('failed', outage(10));
      await h.tick();
      await h.tick();
      expect(rebases(h)).toHaveLength(1);
      h.endCommandsAs('failed', outage(60));
      h.db.clock.advance(10 * 60_000);
      await h.tick();
      expect(rebases(h).map((sent) => sent.idempotencyKey)).toEqual([
        `epic-main-${key}-web@${head}`,
        `epic-main-${key}-web@${head}-after-command-1`,
      ]);
      await h.tick();
      expect(rebases(h)).toHaveLength(2);
      expect((await h.backlogs.events(1, 50)).filter((event) => event.kind === 'rebase-refused')).toEqual([]);
    });

  it('tries a code host outage again once, after its next try, from the stored command alone', () =>
    triesOutageAgainOnce({}));

  it('tries a code host outage again once, after its next try, from a stored code and retryAt', () =>
    triesOutageAgainOnce({ code: 'HOST_UNAVAILABLE' }));
});
