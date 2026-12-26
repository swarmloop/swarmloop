import { BadRequestException } from '@nestjs/common';
import type { BacklogTurnAction } from '../../../agent-result/definitions/backlog-turn';
import { withPlanner } from './planner-scenarios.spec-helpers';

type Harness = Parameters<Parameters<typeof withPlanner>[0]>[0];

type BacklogAction = Parameters<Harness['calls']['run']>[1];

/** Runs one action of a planner turn through the real BacklogActions in a transaction, as the turn does. */
async function runAction(harness: Harness, action: BacklogAction): Promise<void> {
  const backlog = (await harness.backlogs.findBacklog('alpha'))!;
  await harness.backlogs.transaction((writers) =>
    harness.calls.run({ owner: 'owner', backlog, context: { turn: 'turn-1', writers, afterCommit: [] } }, action),
  );
}

const wrong = (action: unknown): never => action as never;

describe('PlannerBacklogCalls', () => {
  it('refuses a changeTask with a string where an array is due, naming the field, and writes nothing', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed(['web']);
      await runAction(harness, {
        action: 'addTasks',
        tasks: [{ id: 'one', title: 'One', description: 'D', repositories: ['web'], files: ['one.ts'] }],
      });
      await expect(runAction(harness, wrong({ action: 'changeTask', task: 'one', proof: '' }))).rejects.toThrow(
        '"proof" must be an array',
      );
      const [task] = await harness.tasks(backlogId);
      expect(task).toMatchObject({ slug: 'one', proof: [], revision: 0 });
    }));

  it('refuses an addTasks with a wrong field or a missing title, and writes nothing', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed(['web']);
      const refused = [
        { id: 'a', title: 'A', description: 'D', proof: '' },
        { id: 'a', description: 'D' },
        { id: 'a', title: 'A', description: 'D', colour: 'red' },
      ];
      const fields = ['proof', 'title', 'colour'];
      for (const [index, task] of refused.entries()) {
        const call = runAction(harness, wrong({ action: 'addTasks', tasks: [task] }));
        await expect(call).rejects.toThrow(BadRequestException);
        await expect(call).rejects.toThrow(fields[index]);
      }
      expect(await harness.tasks(backlogId)).toEqual([]);
    }));

  it("a deleteMilestone deletes the milestone through the owner's action", () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed(['web']);
      await runAction(harness, { action: 'proposeMilestone', title: 'Second', goal: 'G' });
      await runAction(harness, {
        action: 'addTasks',
        tasks: [{ id: 'one', title: 'One', description: 'D', repositories: ['web'], files: ['one.ts'], milestone: 2 }],
      });

      await runAction(harness, { action: 'deleteMilestone', milestone: 2 });

      expect((await harness.backlogs.milestones(backlogId)).map((milestone) => milestone.number)).toEqual([1]);
      expect(await harness.tasks(backlogId)).toEqual([]);
    }));

  it('accepts each kind of action with body fields only, so action and reason are not handed on', () =>
    withPlanner(async (harness) => {
      const { backlogId } = await harness.seed(['web']);
      const actions: BacklogTurnAction[] = [
        { action: 'proposeMilestone', title: 'Second', goal: 'G', reason: 'why' },
        { action: 'addRequirements', milestone: 1, texts: ['third'], reason: 'why' },
        { action: 'recordDecision', text: 'kept', reason: 'why' },
        { action: 'addItem', id: 'item', title: 'Item', description: 'D', reason: 'why' },
        { action: 'changeTask', task: 'item', repositories: ['web'], files: ['i.ts'], reason: 'why' },
        { action: 'moveItem', task: 'item', milestone: 1, reason: 'why' },
        { action: 'closeRequirement', id: 'M1.R1', evidence: 'on main', reason: 'why' },
      ] as BacklogTurnAction[];
      for (const action of actions) await runAction(harness, wrong(action));
      expect((await harness.backlogs.decisions(backlogId)).map((decision) => decision.text)).toEqual(['kept']);
      expect((await harness.tasks(backlogId)).map((task) => task.slug)).toEqual(['item']);
      expect((await harness.backlogs.milestones(backlogId)).map((milestone) => milestone.title)).toContain('Second');
    }));
});
