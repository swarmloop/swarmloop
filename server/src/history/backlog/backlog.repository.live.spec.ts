import type { BacklogChange } from '../../live/change';
import type { DecisionRecord } from './writers';
import { LiveHub } from '../../live/live.hub';
import type { BacklogRepository } from './backlog.repository';
import { NOW, seedBacklog, task, withBacklogs } from './backlog.repository.spec-helpers';
import type { repositoryDatabase } from '../repository.spec-helpers';

describe('BacklogRepository', () => {
  describe('the task write listener', () => {
    function listening(backlogs: BacklogRepository) {
      const heard: unknown[] = [];
      backlogs.registerListener({
        taskSaved: async (before, after) => void heard.push(['saved', before?.description ?? null, after.description]),
        taskDeleted: async (gone) => void heard.push(['deleted', gone.slug]),
        decisionsEnded: async (records) => void heard.push(['ended', records.map((record) => record.text)]),
      });
      return heard;
    }

    it('hears an add, a change, a delete and an ended decision once each write committed, and no new decision', () =>
      withBacklogs(async (backlogs) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const heard = listening(backlogs);

        const saved = await backlogs.saveTask(task(id, 'one', { depends: [] }));
        await backlogs.saveTask({ ...saved, description: 'Changed' });
        const line = await backlogs.addDecision({ backlogId: id, text: 'Use SQLite', who: 'ada', createdAt: NOW });
        await backlogs.endDecisions(id, { ids: [line.id as number] }, 'replaced', NOW);
        await backlogs.deleteTask(saved.id as number);

        expect(heard).toEqual([
          ['saved', null, 'Do the work'],
          ['saved', 'Do the work', 'Changed'],
          ['ended', ['Use SQLite']],
          ['deleted', 'one'],
        ]);
      }));

    it('hears nothing of a transaction that rolls back, and waits for the listener before it returns', () =>
      withBacklogs(async (backlogs) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const heard = listening(backlogs);
        await expect(
          backlogs.transaction(async (writers) => {
            await writers.saveTask(task(id, 'lost', { depends: [] }));
            throw new Error('stop');
          }),
        ).rejects.toThrow('stop');
        expect(heard).toEqual([]);

        let finished = false;
        backlogs.registerListener({
          taskSaved: async () => {
            await new Promise((resolve) => setImmediate(resolve));
            finished = true;
          },
          taskDeleted: async () => undefined,
          decisionsEnded: async () => undefined,
        });
        await backlogs.saveTask(task(id, 'kept', { depends: [] }));
        expect(finished).toBe(true);
      }));
  });

  describe('the change a transaction reports to the live hub', () => {
    function heardBy(db: Awaited<ReturnType<typeof repositoryDatabase>>) {
      const hub = db.app.get(LiveHub);
      const backlogChanges: BacklogChange[] = [];
      const labels: string[] = [];
      hub.onBacklogChanged((change) => backlogChanges.push(change));
      hub.onChanged((change) => {
        if (change.kind === 'label') labels.push(change.key);
      });
      return { backlogChanges, labels };
    }

    it("reports one change with the task a person's write saved, and the task it deleted", () =>
      withBacklogs(async (backlogs, db) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const { backlogChanges, labels } = heardBy(db);

        const saved = await backlogs.saveTask(task(id, 'one', { depends: [] }));
        await backlogs.deleteTask(saved.id as number);

        const empty = {
          backlog: 'swarmloop',
          own: false,
          mergeMode: false,
          milestones: [],
          firstDecisionId: null,
          endedDecisionIds: [],
          requirements: false,
          events: 0,
          descriptions: [],
        };
        expect(backlogChanges).toEqual([
          { ...empty, tasks: ['one'], descriptions: ['one'], removedTasks: [] },
          { ...empty, tasks: [], removedTasks: ['one'] },
        ]);
        expect(labels).toEqual(['one-1', 'one-1']);
      }));

    it('names the tasks that waited for a deleted task as changed, since their dependency went with it', () =>
      withBacklogs(async (backlogs, db) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const base = await backlogs.saveTask(task(id, 'base', { depends: [] }));
        await backlogs.saveTask(task(id, 'next', { depends: ['base'] }));
        const { backlogChanges } = heardBy(db);

        await backlogs.deleteTask(base.id as number);

        expect(backlogChanges).toMatchObject([{ tasks: ['next'], removedTasks: ['base'] }]);
      }));

    it("reports one change with everything a planner turn's transaction wrote", () =>
      withBacklogs(async (backlogs, db) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const { backlogChanges } = heardBy(db);
        const decided: DecisionRecord[] = [];

        await backlogs.transaction(async (writers) => {
          const milestone = await writers.saveMilestone({
            backlogId: id,
            number: 2,
            title: 'Second',
            goal: 'Goal',
            status: 'proposed',
            createdAt: NOW,
          });
          await writers.saveRequirement({
            milestoneId: milestone.id as number,
            ref: 'M2.R1',
            text: 'It works',
            status: 'open',
          });
          await writers.saveTask(task(id, 'first', { milestoneId: milestone.id as number, depends: [] }));
          await writers.saveTask(task(id, 'second', { milestoneId: milestone.id as number, depends: [] }));
          decided.push(await writers.addDecision({ backlogId: id, text: 'Use SQLite', who: 'ada', createdAt: NOW }));
          await writers.addDecision({ backlogId: id, text: 'Use Postgres', who: 'ada', createdAt: NOW });
          await writers.recordEvent(id, 'turn-1', 'action', { action: 'add tasks' });
          await writers.recordEvent(id, 'turn-1', 'action', { action: 'add tasks' });
          await writers.saveBacklog({ ...(await writers.findBacklog('swarmloop'))!, paused: false });
        });

        expect(backlogChanges).toEqual([
          {
            backlog: 'swarmloop',
            own: true,
            mergeMode: false,
            tasks: ['first', 'second'],
            descriptions: ['first', 'second'],
            removedTasks: [],
            milestones: [2],
            firstDecisionId: decided[0].id,
            endedDecisionIds: [],
            requirements: true,
            events: 1,
          },
        ]);
      }));

    it('reports the ids of the decisions a write ended in its change', () =>
      withBacklogs(async (backlogs, db) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const { backlogChanges } = heardBy(db);
        const line = await backlogs.addDecision({ backlogId: id, text: 'Use SQLite', who: 'ada', createdAt: NOW });

        const ended = await backlogs.endDecisions(id, { ids: [line.id as number] }, 'replaced', NOW);

        expect(ended.map((record) => record.id)).toEqual([line.id]);
        expect(backlogChanges.at(-1)).toMatchObject({ endedDecisionIds: [line.id] });
      }));

    it('reports a merge mode change, and not a pause, with the milestone a task moved from', () =>
      withBacklogs(async (backlogs, db) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const first = await backlogs.saveMilestone({
          backlogId: id,
          number: 1,
          title: 'A',
          goal: '',
          status: 'active',
          createdAt: NOW,
        });
        const second = await backlogs.saveMilestone({
          backlogId: id,
          number: 2,
          title: 'B',
          goal: '',
          status: 'proposed',
          createdAt: NOW,
        });
        const saved = await backlogs.saveTask(task(id, 'one', { milestoneId: first.id as number, depends: [] }));
        const { backlogChanges } = heardBy(db);
        const backlog = (await backlogs.findBacklog('swarmloop'))!;

        await backlogs.transaction(async (writers) => {
          await writers.saveBacklog({ ...backlog, paused: true });
          await writers.saveTask({ ...saved, milestoneId: second.id as number });
        });
        await backlogs.transaction((writers) =>
          writers.saveBacklog({ ...backlog, mergeMode: 'green' }).then(() => undefined),
        );

        expect(backlogChanges.map((change) => [change.mergeMode, change.milestones.sort()])).toEqual([
          [false, [1, 2]],
          [true, []],
        ]);
      }));

    it('reports nothing for a transaction that wrote nothing or threw', () =>
      withBacklogs(async (backlogs, db) => {
        const id = (await seedBacklog(backlogs)).id as number;
        const { backlogChanges, labels } = heardBy(db);

        await backlogs.transaction(async (writers) => void (await writers.milestones(id)));
        await expect(
          backlogs.transaction(async (writers) => {
            await writers.saveTask(task(id, 'lost', { depends: [] }));
            throw new Error('stop');
          }),
        ).rejects.toThrow('stop');

        expect(backlogChanges).toEqual([]);
        expect(labels).toEqual([]);
      }));
  });
});
