import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { REASON } from '../../../contract/states/run-state';
import { backgroundWork } from '../../../core/runtime/background-work';
import { backlogTurn } from '../../places/place-line';
import { activeBacklog, withBacklogHarness } from '../main/backlog.spec-helpers';

describe('BacklogScheduler places', () => {
  it('starts a new task when a started run failed', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      for (const slug of ['a', 'b', 'c']) await h.seedTask(id, slug, { milestoneId });
      await h.tick();
      for (const { key } of h.starts) await h.moveRun(key, { status: 'running', currentStep: 'implement' });
      await h.seedTask(id, 'd', { milestoneId });
      await h.tick();
      expect(h.started()).toEqual(['a', 'b', 'c']);
      expect((await h.task(id, 'd')).note).toBe('waits for a free place: 3 of RUNS_PARALLEL');
      await h.moveRun(h.starts[0].key, { status: 'failed', currentStep: 'implement' });
      await h.tick();
      expect(h.started()).toEqual(['a', 'b', 'c', 'd']);
    }));

  it('a waiting run holds no place', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      for (const slug of ['a', 'b', 'c']) await h.seedTask(id, slug, { milestoneId });
      await h.tick();
      for (const { key } of h.starts) await h.moveRun(key, { status: 'running', currentStep: 'implement' });
      await h.moveRun(h.starts[0].key, { status: 'waiting', currentStep: 'implement' });
      await h.seedTask(id, 'd', { milestoneId });
      await h.tick();
      expect(h.started()).toEqual(['a', 'b', 'c', 'd']);
    }));

  it('a run whose agent waits for a free place keeps its place', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      for (const slug of ['a', 'b', 'c']) await h.seedTask(id, slug, { milestoneId });
      await h.tick();
      for (const { key } of h.starts) await h.moveRun(key, { status: 'running', currentStep: 'implement' });
      await h.moveRun(h.starts[0].key, {
        status: 'running',
        currentStep: 'implement',
        facts: { startWait: { code: REASON.agentPlace, message: 'Waiting for a free agent place' } },
      });
      await h.seedTask(id, 'd', { milestoneId });
      await h.tick();
      expect(h.started()).toEqual(['a', 'b', 'c']);
      expect((await h.task(id, 'd')).note).toBe('waits for a free place: 3 of RUNS_PARALLEL');
      await h.moveRun(h.starts[0].key, { status: 'running', currentStep: 'implement' });
      await h.moveRun(h.starts[1].key, { status: 'done', currentStep: 'done', merge: { merged: {} } });
      await h.tick();
      expect(h.started()).toEqual(['a', 'b', 'c', 'd']);
    }));

  it('shares the places of the server between two backlogs in turns', () =>
    withBacklogHarness(async (h) => {
      const one = await activeBacklog(h, 'one');
      const two = await h.seedBacklog('two', { owner: 'bob' });
      const milestone = await h.seedMilestone(two.id as number, 1);
      for (const slug of ['a1', 'a2', 'a3']) await h.seedTask(one.id, slug, { milestoneId: one.milestoneId });
      for (const slug of ['b1', 'b2', 'b3']) await h.seedTask(two.id as number, slug, { milestoneId: milestone.id });
      await h.tick();
      expect(h.started()).toEqual(['a1', 'a2', 'b1']);
      expect(h.starts.map((start) => start.owner)).toEqual(['ada', 'ada', 'bob']);
      for (const start of h.starts)
        await h.moveRun(start.key, { status: 'done', currentStep: 'done', merge: { merged: {} } });
      await h.tick();
      expect(h.started().slice(3)).toEqual(['a3', 'b2', 'b3']);
    }));

  it('counts a planned run in neither the started tasks nor the places', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId });
      await h.seedTask(id, 'b', { milestoneId, depends: ['a'] });
      await h.seedTask(id, 'c', { milestoneId });
      await h.tick();
      expect(h.started()).toEqual(['a', 'c']);
      for (const { key } of h.starts) await h.moveRun(key, { status: 'running', currentStep: 'implement' });
      expect((await h.runs.heldPlaces()).length).toBe(2);
      expect(await h.task(id, 'b')).toMatchObject({ runKey: null, note: 'waiting for a' });
    }, 2));

  it('starts no more tasks than the keeper grants, counting a run outside the backlog', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedDoneRun('outside-1', []);
      await h.moveRun('outside-1', { status: 'running', currentStep: 'implement' });
      for (const slug of ['a', 'b', 'c', 'd']) await h.seedTask(id, slug, { milestoneId });
      await h.tick();
      expect(h.started()).toEqual(['a', 'b']);
      expect((await h.task(id, 'c')).note).toBe('waits for a free place: 3 of RUNS_PARALLEL');
    }, 3));

  it('starts a run now task before a task of a lower position', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'early', { milestoneId, position: 0 });
      await h.seedTask(id, 'now', { milestoneId, position: 5, runNow: true });
      await h.tick();
      expect(h.started()).toEqual(['now']);
      expect((await h.task(id, 'early')).note).toBe('waits for a free place: 1 of RUNS_PARALLEL');
    }, 1));

  it('leaves a place kept for an epic with its parts: the next task starts once the epic has no part ready', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      const turn = backlogTurn(id);
      await h.seedDoneRun('epic-1', []);
      await h.moveRun('epic-1', {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: ERROR_CODES.SUBTASK_WAITING, message: 'subtasks' },
      });
      const parts = ['p1', 'p2', 'p3', 'p4', 'p5'].map((part, order) => ({
        id: part,
        position: 0,
        order,
        runNow: false,
      }));
      const offer = { source: 'epic:epic-1', turn, entries: parts };
      const grant = (await h.keeper().take([offer])).get('epic:epic-1');
      expect(grant?.places).toBe(4);
      await h.seedTask(id, 'next', { milestoneId, position: 1 });

      await h.tick();
      expect(h.started()).toEqual([]);
      expect((await h.task(id, 'next')).note).toBe('waits for a free place: 4 of RUNS_PARALLEL');

      await h.keeper().take([{ ...offer, entries: [] }]);
      await h.tick();
      expect(h.started()).toEqual(['next']);
    }, 4));

  it('gives back the places kept for a backlog whose turn never came because the pass failed', () =>
    withBacklogHarness(async (h) => {
      const first = await activeBacklog(h, 'one');
      const second = await activeBacklog(h, 'two');
      await h.seedTask(first.id, 'a', { milestoneId: first.milestoneId });
      await h.seedTask(second.id, 'b', { milestoneId: second.milestoneId });
      jest.spyOn(h.backlogs, 'isOpen').mockRejectedValue(new Error('database gone'));

      await expect(h.tick()).rejects.toThrow('database gone');

      expect(h.started()).toEqual([]);
      expect(h.keeper().held()).toBe(0);
    }, 2));

  describe('a wake of the keeper', () => {
    it('makes one more pass after the pass that runs, which starts what the pass did not read', () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        let first = true;
        const stop = h.scheduler().afterEvents(async () => {
          if (!first) return;
          first = false;
          await h.seedTask(id, 'late', { milestoneId });
          h.keeper().backlogWake();
        });

        await h.tick();
        await backgroundWork.settled();
        stop();

        expect(h.started()).toEqual(['late']);
      }));

    it('starts a pass when none runs', () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        await h.seedTask(id, 'a', { milestoneId });

        h.keeper().backlogWake();
        await backgroundWork.settled();

        expect(h.started()).toEqual(['a']);
      }));

    it('starts nothing once the scheduler is destroyed', () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        await h.seedTask(id, 'a', { milestoneId });
        await h.scheduler().onModuleDestroy();

        h.keeper().backlogWake();
        await backgroundWork.settled();

        expect(h.started()).toEqual([]);
      }));
  });

  describe('a backlog paused after the pass read the backlogs', () => {
    it('starts the other backlog, keeps its place counting, and starts the paused one once it is open again', () =>
      withBacklogHarness(async (h) => {
        const first = await activeBacklog(h, 'one');
        const second = await activeBacklog(h, 'two');
        await h.seedTask(first.id, 'a', { milestoneId: first.milestoneId });
        await h.seedTask(second.id, 'b', { milestoneId: second.milestoneId });
        const stop = h.scheduler().afterEvents(() => h.setPaused('one', true));
        await h.tick();
        expect(h.started()).toEqual(['b']);
        expect(await h.task(first.id, 'a')).toMatchObject({ runKey: null, note: '' });
        await h.moveRun(h.starts[0].key, { status: 'running', currentStep: 'implement' });
        expect((await h.runs.heldPlaces()).length).toBe(1);

        stop();
        await h.setPaused('one', false);
        await h.tick();
        expect(h.started()).toEqual(['b', 'a']);
      }, 2));
  });
});
