import { ConflictException } from '@nestjs/common';
import { chainBacklog, saveEdges } from '../scheduling/file-chain';
import { withBacklogHarness } from '../main/backlog.spec-helpers';
import { startRun, started, task, tasksOf, withActions } from './task-actions.spec-helpers';

describe('task actions chain', () => {
  it('adds tasks at the end of the plan order and chains the ones that share a file, keeping outside depends', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('base', { files: ['x.ts'] })]);
      await harness.actions.addTasks('ada', 'shop', [
        task('one', { files: ['a.ts'], depends: ['base'] }),
        task('two', { files: ['a.ts'] }),
        task('three', { files: ['b.ts'] }),
      ]);
      const tasks = await tasksOf(harness);
      expect(tasks.map((record) => record.slug)).toEqual(['base', 'one', 'two', 'three']);
      expect(tasks.map((record) => record.position)).toEqual([1, 2, 3, 4]);
      expect(tasks.map((record) => record.depends)).toEqual([[], ['base'], ['one'], []]);
      expect(tasks[2]).toMatchObject({ madeBy: 'person', status: 'waiting', runKey: null, milestoneId: null });
    }));

  it('refuses a batch whose shared-file chain would close a cycle through a requirement, and writes nothing', () =>
    withActions(async (harness) => {
      const backlog = (await harness.backlogs.findBacklog('shop')) as { id: number };
      const milestone = await harness.backlogs.saveMilestone({
        backlogId: backlog.id,
        number: 1,
        title: 'M1',
        goal: '',
        status: 'active',
        createdAt: '2026-11-12T10:00:00Z',
      });
      await harness.backlogs.saveRequirement({
        milestoneId: milestone.id as number,
        ref: 'M1.R1',
        text: 'one',
        status: 'open',
      });
      await expect(
        harness.actions.addTasks('ada', 'shop', [
          task('a', { files: ['x.ts'], depends: ['M1.R1'] }),
          task('b', { files: ['x.ts'], covers: ['M1.R1'] }),
        ]),
      ).rejects.toThrow('circle');
      expect(await tasksOf(harness)).toEqual([]);
    }));

  it('chains an added task behind a running task that shares a file, and shows why in the decisions', () =>
    withActions(async (harness) => {
      await started(harness, 'live');
      await harness.actions.addTasks('ada', 'shop', [task('next', { files: ['live.ts', 'other.ts'] })]);
      expect((await tasksOf(harness)).map((record) => record.depends)).toEqual([[], ['live']]);
      expect((await tasksOf(harness))[1].files).toEqual(['live.ts', 'other.ts']);
      expect(await harness.backlogs.decisions(1)).toMatchObject([
        { text: 'next depends on live: both change live.ts', who: 'ada' },
      ]);
    }));

  it('chains a changed task that now shares a file, and the later task that shares its new file', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b'), task('c')]);
      await harness.actions.changeTask('ada', 'shop', 'b', { files: ['a.ts', 'c.ts'] });
      const tasks = await tasksOf(harness);
      expect(tasks.map((record) => record.depends)).toEqual([[], ['a'], ['b']]);
      expect(tasks.map((record) => record.revision)).toEqual([0, 1, 0]);
      expect((await harness.backlogs.decisions(1)).map(({ text }) => text)).toEqual([
        'b depends on a: both change a.ts',
        'c depends on b: both change c.ts',
      ]);
    }));

  it('refuses a remake of the chain that read a task before a person changed it, and writes nothing', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('a', { files: ['a.ts'] }), task('b', { files: ['b.ts'] })]);
      const read = await tasksOf(harness);
      const chained = chainBacklog(
        read.map((record) => (record.slug === 'b' ? { ...record, files: ['a.ts'] } : record)),
        await harness.backlogs.milestones(1),
        new Map(),
      );
      expect(chained.touched).toEqual(['b']);
      await harness.actions.changeTask('ada', 'shop', 'b', { title: 'Changed' });

      await expect(
        harness.backlogs.transaction((writers) =>
          saveEdges(writers, chained, new Set(), { backlogId: 1, who: 'swarmloop', at: '2026-11-12T10:00:00Z' }),
        ),
      ).rejects.toThrow('b changed since it was read: it is now revision 1');

      expect(
        (await tasksOf(harness)).map(({ slug, title, depends, revision }) => [slug, title, depends, revision]),
      ).toEqual([
        ['a', 'Title a', [], 0],
        ['b', 'Changed', [], 1],
      ]);
      expect(await harness.backlogs.decisions(1)).toEqual([]);
    }));

  it('chains a task moved into a milestone before the items that share its file', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.addTasks('ada', 'shop', [task('a'), task('b')]);
      const stored = (await tasksOf(harness))[1];
      await harness.backlogs.saveTask({ ...stored, files: ['a.ts'] });
      await harness.actions.moveItem('ada', 'shop', 'b', { milestone: 1 });
      expect((await tasksOf(harness)).map((record) => record.depends)).toEqual([['b'], []]);
      expect((await harness.backlogs.decisions(1)).map(({ text }) => text)).toEqual([
        'a depends on b: both change a.ts',
      ]);
    }));

  it('gives the depend to the task moved into a later milestone, never to the task of the active one', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Two', goal: '' });
      await harness.actions.runBacklog('ada', 'shop');
      await harness.actions.addTasks('ada', 'shop', [task('old', { files: ['x.ts'] })]);
      await harness.actions.addTasks('ada', 'shop', [task('now', { milestone: 1, files: ['x.ts'] })]);
      await harness.actions.moveItem('ada', 'shop', 'old', { milestone: 2 });
      expect((await tasksOf(harness)).map((record) => [record.slug, record.depends])).toEqual([
        ['old', ['now']],
        ['now', []],
      ]);
    }));

  it('never makes a task of the active milestone wait for a task of a queued one', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Two', goal: '' });
      await harness.actions.runMilestone('ada', 'shop', 2);
      await harness.actions.runMilestone('ada', 'shop', 1);
      await harness.actions.addTasks('ada', 'shop', [task('queued', { milestone: 1, files: ['x.ts'] })]);
      await harness.actions.addTasks('ada', 'shop', [task('active', { milestone: 2, files: ['x.ts'] })]);
      expect((await tasksOf(harness)).map((record) => [record.slug, record.depends])).toEqual([
        ['queued', ['active']],
        ['active', []],
      ]);
    }));

  it('adds an edge to a task that has not started and never to a started one that is later in the plan', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('early'), task('late')]);
      const late = (await tasksOf(harness))[1];
      await harness.backlogs.saveTask({ ...late, files: ['early.ts'] });
      await startRun(harness, late.key);
      await harness.actions.addTasks('ada', 'shop', [task('third', { files: ['early.ts'] })]);
      expect((await tasksOf(harness)).map((record) => [record.slug, record.depends])).toEqual([
        ['early', ['late']],
        ['late', []],
        ['third', ['early']],
      ]);
      expect((await tasksOf(harness))[0].revision).toBe(0);
    }));

  it('takes an edge off a started task, and the chain does not put it back', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [
        task('early', { files: ['x.ts'] }),
        task('late', { files: ['x.ts'] }),
      ]);
      const late = (await tasksOf(harness))[1];
      expect(late.depends).toEqual(['early']);
      await startRun(harness, late.key);
      await harness.actions.changeTask('ada', 'shop', 'late', { depends: [] });
      await harness.actions.addTasks('ada', 'shop', [task('third', { files: ['x.ts'] })]);
      expect((await tasksOf(harness)).find((record) => record.slug === 'late')!.depends).toEqual([]);
    }));

  it('remakes the chain from a move, keeps what a person wrote, and lets a task move above a started task', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [
        task('a', { files: ['server/src/api/'] }),
        task('b', { files: ['server/src/api/x.ts'] }),
        task('d'),
        task('c', { depends: ['d'] }),
      ]);
      const read = async (slug: string) => (await tasksOf(harness)).find((record) => record.slug === slug)!;
      expect(await read('b')).toMatchObject({ depends: ['a'], chained: ['a'] });

      await harness.actions.changeTask('ada', 'shop', 'b', { position: 0 });

      expect(await read('a')).toMatchObject({ depends: ['b'], chained: ['b'] });
      expect(await read('b')).toMatchObject({ depends: [], chained: [] });
      expect((await harness.backlogs.decisions(1)).map(({ text }) => text)).toEqual([
        'b depends on a: both change server/src/api/x.ts',
        'a depends on b: both change server/src/api/x.ts',
      ]);

      await expect(harness.actions.changeTask('ada', 'shop', 'c', { position: 0 })).rejects.toThrow(
        new ConflictException('c waits for d: it stays below it'),
      );
      expect(await read('c')).toMatchObject({ depends: ['d'], chained: [] });

      await started(harness, 'live');
      await harness.actions.addTasks('ada', 'shop', [task('next', { files: ['live.ts', 'next.ts'] })]);
      expect(await read('next')).toMatchObject({ depends: ['live'], chained: ['live'] });
      await harness.actions.changeTask('ada', 'shop', 'next', { position: 0 });
      expect(await read('next')).toMatchObject({ depends: ['live'], position: 0 });
    }));

  it("keeps as the chain's an edge to a task added later in the same batch", () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Two', goal: '' });
      await harness.actions.runBacklog('ada', 'shop');
      await harness.actions.addTasks('ada', 'shop', [
        task('queued', { milestone: 2, files: ['x.ts'] }),
        task('active', { milestone: 1, files: ['x.ts'] }),
      ]);
      const tasks = await tasksOf(harness);
      expect(tasks.find((record) => record.slug === 'queued')).toMatchObject({
        depends: ['active'],
        chained: ['active'],
      });
    }));

  it('drops a chain edge that an older rule made between two repositories that share README.md, keeps a written dependency, and starts the task that waited only for it', () =>
    withBacklogHarness(async (harness) => {
      harness.setMain('web');
      harness.setMain('api');
      const backlog = (await harness.seedBacklog('shop', { repositories: ['web', 'api'] })) as { id: number };
      const milestone = (await harness.seedMilestone(backlog.id, 1, 'active')) as { id: number };
      const milestoneId = milestone.id;
      await harness.seedTask(backlog.id, 'web-readme', { milestoneId, repositories: ['web'], files: ['README.md'] });
      await harness.seedTask(backlog.id, 'api-readme', {
        milestoneId,
        repositories: ['api'],
        files: ['README.md'],
        depends: ['web-readme'],
        chained: ['web-readme'],
      });
      await harness.seedTask(backlog.id, 'api-kept', {
        milestoneId,
        repositories: ['api'],
        files: ['x.ts'],
        depends: ['web-readme'],
      });
      expect((await harness.task(backlog.id, 'api-readme')).depends).toEqual(['web-readme']);

      await harness.moves.onApplicationBootstrap();

      expect(await harness.task(backlog.id, 'api-readme')).toMatchObject({ depends: [], chained: [] });
      expect(await harness.task(backlog.id, 'api-kept')).toMatchObject({ depends: ['web-readme'] });
      expect(await harness.backlogs.decisions(backlog.id)).toEqual([]);

      const revision = (await harness.task(backlog.id, 'api-readme')).revision;
      await harness.moves.onApplicationBootstrap();
      expect(await harness.task(backlog.id, 'api-readme')).toMatchObject({ revision });
      expect(await harness.backlogs.decisions(backlog.id)).toEqual([]);

      await harness.tick();
      expect(harness.started()).toContain('api-readme');
    }));
});
