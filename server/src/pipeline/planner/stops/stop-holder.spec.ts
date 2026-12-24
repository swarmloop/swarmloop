import { join } from 'path';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { NEEDS_ANSWERS } from '../../../contract/reasons/reason-words';
import type { RunEntity } from '../../../history/entities';
import { storeRun } from '../../../testing/store-run.spec-helpers';
import { copyMainWithOrigin, git } from '../../../testing/git-fixture';
import { plannerFacts, stopFactsOf } from '../../backlog/planner/planner-facts.spec-helpers';
import type { StopFacts } from './stop-facts';
import { StopHolder } from './stop-holder';
import type { PlannerOwnTurn } from '../own-turn';

type Harness = Awaited<ReturnType<typeof plannerFacts>>;

async function withHarness(body: (h: Harness) => Promise<void>): Promise<void> {
  const h = await plannerFacts();
  try {
    await body(h);
  } finally {
    await h.close();
  }
}

function holderOf(h: Harness, facts: StopFacts = stopFactsOf(h.app), ownTurn?: PlannerOwnTurn): StopHolder {
  return new StopHolder(h.chats, h.runs, h.backlogs, facts, h.clock, ownTurn);
}

/** An own turn that records the runs it is started for. */
function ownTurnRecording(started: string[]): PlannerOwnTurn {
  return { background: (key: string) => started.push(key) } as unknown as PlannerOwnTurn;
}

async function runOf(h: Harness, key: string): Promise<RunEntity> {
  return (await h.runs.findRun(key)) as NonNullable<Awaited<ReturnType<typeof h.runs.findRun>>>;
}

/** A run that is a part of the run `parent`, with the run's own state set by the caller. */
async function partOf(h: Harness, key: string, parent: string): Promise<void> {
  await h.addRun(key);
  const part = await runOf(h, key);
  part.parentRunId = (await runOf(h, parent)).id;
  await storeRun(h.runs, part);
}

const refused = { code: 'GIT_RULES', message: 'the branch was refused' };

describe('StopHolder', () => {
  it("writes a failed part's stop into its epic's chat, with its step, its reason and the heads of its work trees", () =>
    withHarness(async (h) => {
      await h.addRun('epic-1');
      await partOf(h, 'part-1', 'epic-1');
      await h.endRun('part-1', 'failed', 'review', 'stopped', refused);
      const { clone } = copyMainWithOrigin(join(h.root, 'worktrees', 'part-1'), 'web');

      await holderOf(h).hold(await runOf(h, 'part-1'));

      const { entries } = await h.chats.read('epic-1');
      expect(entries).toMatchObject([
        { kind: 'stop', role: 'planner', state: 'pending', from: 'review', link: 'part-1' },
      ]);
      expect(entries[0].text).toContain('Run part-1 cannot go on at review (GIT_RULES): the branch was refused.');
      expect(entries[0].text).toContain(`web=${git(clone, ['rev-parse', 'HEAD'])}`);
      expect(entries[0].ends).toEqual({
        endRun: 'part-1',
        endStep: 'review',
        endCode: 'GIT_RULES',
        endHeads: `web=${git(clone, ['rev-parse', 'HEAD'])}`,
      });
      expect((await h.chats.read('part-1')).entries).toEqual([]);
    }));

  it("writes a free run's stop into its own chat", () =>
    withHarness(async (h) => {
      await h.addRun('free-1');
      await h.endRun('free-1', 'failed', 'implement', 'stopped', refused);

      await holderOf(h).hold(await runOf(h, 'free-1'));

      expect((await h.chats.read('free-1')).entries).toMatchObject([{ kind: 'stop', link: 'free-1' }]);
    }));

  it('starts the own turn of a free run in the background while its stop is pending, and not once it is taken', () =>
    withHarness(async (h) => {
      await h.addRun('free-1');
      await h.endRun('free-1', 'failed', 'implement', 'stopped', refused);
      const started: string[] = [];
      const holder = holderOf(h, stopFactsOf(h.app), ownTurnRecording(started));

      await holder.hold(await runOf(h, 'free-1'));
      expect(started).toEqual(['free-1']);

      const [stop] = (await h.chats.read('free-1')).entries;
      await h.chats.markTaken('free-1', [stop.key]);
      await holder.hold(await runOf(h, 'free-1'));
      expect(started).toEqual(['free-1']);
    }));

  it("starts no turn for a part's stop, which its epic's planner takes", () =>
    withHarness(async (h) => {
      await h.addRun('epic-1');
      await partOf(h, 'part-1', 'epic-1');
      await h.endRun('part-1', 'failed', 'review', 'stopped', refused);
      const started: string[] = [];
      const holder = holderOf(h, stopFactsOf(h.app), ownTurnRecording(started));

      await holder.hold(await runOf(h, 'part-1'));
      expect(started).toEqual([]);
    }));

  it("writes nothing for a backlog task's own run, whose event the backlog planner gets", () =>
    withHarness(async (h) => {
      const backlogId = await h.addBacklog();
      await h.addRun('a-1');
      await h.addTask(backlogId, 'a', { runKey: 'a-1' });
      await h.endRun('a-1', 'failed', 'implement', 'stopped', refused);

      await holderOf(h).hold(await runOf(h, 'a-1'));

      expect((await h.chats.read('a-1')).entries).toEqual([]);
    }));

  it('writes nothing for a part that runs, waits on a question, waits on its children or waits on a person', () =>
    withHarness(async (h) => {
      await h.addRun('epic-1');
      const states = [
        { key: 'p-run', status: 'running' as const, reason: undefined },
        { key: 'p-ask', status: 'waiting' as const, reason: { code: NEEDS_ANSWERS, message: 'a question' } },
        {
          key: 'p-kids',
          status: 'waiting' as const,
          reason: { code: ERROR_CODES.SUBTASK_BLOCKED, message: 'blocked' },
        },
        { key: 'p-spend', status: 'waiting' as const, reason: { code: ERROR_CODES.SPEND_LIMIT, message: 'spend' } },
      ];
      for (const { key, status, reason } of states) {
        await partOf(h, key, 'epic-1');
        await h.endRun(key, status, 'review', 'summary', reason);
        await holderOf(h).hold(await runOf(h, key));
      }

      expect((await h.chats.read('epic-1')).entries).toEqual([]);
    }));

  it('writes no stop for a run that went on between the read and the hold', () =>
    withHarness(async (h) => {
      await h.addRun('epic-1');
      await partOf(h, 'part-1', 'epic-1');
      await h.endRun('part-1', 'failed', 'review', 'stopped', refused);
      const stale = await runOf(h, 'part-1');
      await h.moveRun('part-1', { status: 'running', currentStep: 'review' });

      await holderOf(h).hold(stale);

      expect((await h.chats.read('epic-1')).entries).toEqual([]);
    }));

  it('writes no stop for a run that was deleted', () =>
    withHarness(async (h) => {
      await h.addRun('free-1');
      await h.endRun('free-1', 'failed', 'implement', 'stopped', refused);
      const { id } = await runOf(h, 'free-1');
      await h.runs.remove(await runOf(h, 'free-1'));

      await holderOf(h).hold({ id });

      expect((await h.chats.read('free-1')).entries).toEqual([]);
    }));

  it('writes the stop once per visit, and reads no facts for a visit already held', () =>
    withHarness(async (h) => {
      await h.addRun('epic-1');
      await partOf(h, 'part-1', 'epic-1');
      await h.endRun('part-1', 'failed', 'review', 'stopped', refused);
      const facts = stopFactsOf(h.app);
      let reading = true;
      const guarded = {
        of: (run: RunEntity) => {
          if (!reading) throw new Error('the facts of a held visit were read again');
          return facts.of(run);
        },
      } as unknown as StopFacts;
      const holder = holderOf(h, guarded);

      await holder.hold(await runOf(h, 'part-1'));
      reading = false;
      await holder.hold(await runOf(h, 'part-1'));

      expect((await h.chats.read('epic-1')).entries).toHaveLength(1);
    }));

  it('writes a second stop for a later visit of the run', () =>
    withHarness(async (h) => {
      await h.addRun('epic-1');
      await partOf(h, 'part-1', 'epic-1');
      await h.endRun('part-1', 'failed', 'review', 'stopped', refused);
      const holder = holderOf(h);
      await holder.hold(await runOf(h, 'part-1'));
      // The part works again, then fails at the same step: a second wait, so a second event.
      await h.moveRun('part-1', { status: 'running', currentStep: 'review' });
      h.clock.advance(1_000);
      await h.moveRun('part-1', { status: 'failed', currentStep: 'review', reason: refused });

      await holder.hold(await runOf(h, 'part-1'));

      const keys = (await h.chats.read('epic-1')).entries.map((entry) => entry.key);
      expect(keys).toHaveLength(2);
      expect(new Set(keys).size).toBe(2);
    }));

  it('writes two entries for a run that stops twice before any visit', () =>
    withHarness(async (h) => {
      await h.addRun('free-1');
      await h.endRun('free-1', 'failed', 'implement', 'stopped', refused);
      const holder = holderOf(h);
      await holder.hold(await runOf(h, 'free-1'));
      // No visit of the run exists: the run works again, then fails at the same step, a clock tick later.
      await h.moveRun('free-1', { status: 'running', currentStep: 'implement' });
      h.clock.advance(1_000);
      await h.moveRun('free-1', { status: 'failed', currentStep: 'implement', reason: refused });

      await holder.hold(await runOf(h, 'free-1'));

      const { entries } = await h.chats.read('free-1');
      expect(entries.map((entry) => entry.state)).toEqual(['pending', 'pending']);
      expect(new Set(entries.map((entry) => entry.key)).size).toBe(2);
    }));

  it('writes one entry when the same wait is held again, reading the run again', () =>
    withHarness(async (h) => {
      await h.addRun('free-1');
      await h.endRun('free-1', 'failed', 'implement', 'stopped', refused);
      const facts = stopFactsOf(h.app);
      let reading = true;
      const guarded = {
        of: (run: RunEntity) => {
          if (!reading) throw new Error('the facts of a held wait were read again');
          return facts.of(run);
        },
      } as unknown as StopFacts;
      const holder = holderOf(h, guarded);

      await holder.hold(await runOf(h, 'free-1'));
      reading = false;
      await holder.hold(await runOf(h, 'free-1'));

      expect((await h.chats.read('free-1')).entries).toHaveLength(1);
    }));
});
