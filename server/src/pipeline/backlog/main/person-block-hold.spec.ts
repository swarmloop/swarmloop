import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { NEEDS_ANSWERS, REASON } from '../../../contract/reasons/reason-words';
import { storedState } from '../../../history/run-state';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { backlogHarness } from './backlog.spec-helpers';

type Harness = Awaited<ReturnType<typeof backlogHarness>>;
type Change = Parameters<Harness['moveRun']>[1];

async function withHarness(body: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await backlogHarness(3);
  try {
    await body(harness);
  } finally {
    await harness.scheduler().onModuleDestroy();
    await harness.db.close();
  }
}

const RULES: Change = { status: 'waiting', currentStep: 'implement', reason: { code: 'GIT_RULES', message: 'rules' } };
const FAILED: Change = { status: 'failed', currentStep: 'checks', reason: { code: 'CHECK_FAILED', message: 'red' } };

/** A backlog whose task `a` has a run in `change`, and a task `fix` that `a` depends on when `depends` is true. */
async function runDependingOn(h: Harness, change: Change, options: { depends?: boolean; paused?: boolean } = {}) {
  const { depends = true, paused = false } = options;
  h.setMain('web');
  const backlog = await h.seedBacklog('one', { owner: 'ada', repositories: ['web'], paused });
  const key = 'a-run';
  await storeRun(h.runs, h.runs.newWaitingRun(key, null, 'ada'));
  await h.seedTask(backlog.id as number, 'a', { runKey: key, depends: depends ? ['fix'] : [] });
  await h.seedTask(backlog.id as number, 'fix');
  await h.moveRun(key, change);
  return key;
}

const stateOf = async (h: Harness, key: string) => storedState((await h.runs.findRun(key))!);

describe('PersonBlockHold', () => {
  it('holds a run that waits on a person on the main wait with the words of its dependency', () =>
    withHarness(async (h) => {
      const key = await runDependingOn(h, RULES);
      await h.personBlocks.run(await h.backlogs.listBacklogs());
      const { state, reason } = await stateOf(h, key);
      expect(state).toBe('waiting');
      expect(reason).toMatchObject({ code: REASON.waitsForMain, message: 'waiting for fix', on: 'run' });
    }));

  it('holds an epic that a failed part blocked, and records the part with the wait', () =>
    withHarness(async (h) => {
      const key = await runDependingOn(h, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: ERROR_CODES.SUBTASK_BLOCKED, message: 'a subtask is blocked' },
      });
      await h.markSplit(key);
      await h.seedPart(key, 'a-part', FAILED);
      await h.seedPart(key, 'b-part', { status: 'running', currentStep: 'implement' });
      await h.personBlocks.run(await h.backlogs.listBacklogs());
      const { reason } = await stateOf(h, key);
      expect(reason).toMatchObject({ code: REASON.waitsForMain, message: 'waiting for fix' });
      expect(await h.documents.latestBody(key, 'epic_held_parts')).toBe(`${reason?.since}\na-part`);
    }));

  it('leaves an epic one of whose parts waits on a limit as it is, with no record', () =>
    withHarness(async (h) => {
      const key = await runDependingOn(h, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: ERROR_CODES.SUBTASK_BLOCKED, message: 'a subtask is blocked' },
      });
      await h.markSplit(key);
      await h.seedPart(key, 'a-part', FAILED);
      await h.seedPart(key, 'b-part', {
        status: 'waiting',
        reason: { code: ERROR_CODES.SPEND_LIMIT, message: 'limit' },
      });
      await h.personBlocks.run(await h.backlogs.listBacklogs());
      expect((await stateOf(h, key)).reason?.code).toBe(ERROR_CODES.SUBTASK_BLOCKED);
      expect(await h.documents.latestBody(key, 'epic_held_parts')).toBeNull();
    }));

  it.each([
    ['a question', { status: 'waiting', reason: { code: NEEDS_ANSWERS, message: 'questions' } }],
    ['a return', { status: 'waiting', reason: { code: REASON.returned, message: 'returned' } }],
    ['a stall', { status: 'waiting', reason: { code: REASON.stalled, message: 'stalled' } }],
    ['a spend limit', { status: 'waiting', reason: { code: ERROR_CODES.SPEND_LIMIT, message: 'limit' } }],
    ['a loop limit', { status: 'waiting', reason: { code: REASON.loopLimit, message: 'loop' } }],
    ['a stop', { status: 'stopped' }],
    ['a run that works', { status: 'running', currentStep: 'implement' }],
  ] as [string, Change][])('leaves a run with %s as it is', (_name, change) =>
    withHarness(async (h) => {
      const key = await runDependingOn(h, change);
      const before = await stateOf(h, key);
      await h.personBlocks.run(await h.backlogs.listBacklogs());
      expect(await stateOf(h, key)).toEqual(before);
    }),
  );

  it('leaves a run whose task has no unmet dependency as it is', () =>
    withHarness(async (h) => {
      const key = await runDependingOn(h, RULES, { depends: false });
      await h.personBlocks.run(await h.backlogs.listBacklogs());
      expect((await stateOf(h, key)).reason?.code).toBe(ERROR_CODES.GIT_RULES);
    }));

  it('leaves a part as it is, and the run of a paused backlog', () =>
    withHarness(async (h) => {
      const key = await runDependingOn(h, RULES, { paused: true });
      await h.personBlocks.run(await h.backlogs.listBacklogs());
      expect((await stateOf(h, key)).reason?.code).toBe(ERROR_CODES.GIT_RULES);
      await h.setPaused('one', false);
      const part = await h.seedPart(key, 'a-part', RULES);
      await h.personBlocks.run(await h.backlogs.listBacklogs());
      expect((await stateOf(h, part.key)).reason?.code).toBe(ERROR_CODES.GIT_RULES);
    }));

  it('holds no run of a backlog paused after the pass read it', () =>
    withHarness(async (h) => {
      const key = await runDependingOn(h, RULES);
      const read = await h.backlogs.listBacklogs();
      await h.setPaused('one', true);
      await h.personBlocks.run(read);
      expect((await stateOf(h, key)).reason?.code).toBe(ERROR_CODES.GIT_RULES);
    }));
});
