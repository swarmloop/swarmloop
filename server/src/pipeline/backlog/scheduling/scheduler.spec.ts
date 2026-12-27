import { DataSource } from 'typeorm';
import { meterDatabase } from '../../../api/database-meter.spec-helpers';
import { SKIPPED_NOTE } from '../../../contract/states/run-state';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { isPlannedRun } from '../../../history/backlog/task-rows';
import { storedState } from '../../../history/run-state';
import { OPEN_ITEM_KINDS, openItems } from '../../../steps/shared/questions/open-items';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { backgroundWork } from '../../../core/runtime/background-work';
import { ChecksBaselineRepository } from '../../../history/checks-figures/checks-baseline.repository';
import { seedCheck, seedDoneRun } from '../../../history/checks-figures/report-inputs.spec-helpers';
import { placeWaitNote } from '../../../contract/steps/subtask';
import { activeBacklog, withBacklogHarness, type BacklogHarness } from '../main/backlog.spec-helpers';

describe('BacklogScheduler', () => {
  it('sends the checks report of a repository whose checks and CI became twice as slow', () =>
    withBacklogHarness(async (h) => {
      const { id } = await activeBacklog(h);
      for (let index = 1; index <= 20; index++) {
        const run = await seedDoneRun(
          h.db.app,
          `run-${index}`,
          `2025-12-01T${String(index).padStart(2, '0')}:00:00.000Z`,
          {
            backlogId: id,
            checksMs: 900_000,
            ciMs: 900_000,
          },
        );
        await seedCheck(h.db.app, run, `attempt-${index}`, {});
      }
      await h.db.app.get(ChecksBaselineRepository).save({
        backlogId: id,
        repository: 'web',
        lowestMs: 600_000,
        sinceTask: null,
        lastRunKey: 'run-0',
        slowerKey: null,
        updatedAt: '2025-11-30T00:00:00.000Z',
      });

      await h.tick();
      h.db.clock.advance(60_000);
      await h.tick();

      const events = (await h.backlogs.events(id, 20)).filter((event) => event.kind === 'checks-report');
      expect(events.map((event) => event.eventKey)).toEqual(['checks-report:web:slower:run-20']);
    }));

  it('a tick ends as skipped the waiting run of a task saved skipped before, and closes its question', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'old', { milestoneId, status: 'skipped', runKey: 'old-1' });
      const run = await h.runs.change('old-1', (row) => {
        row.currentStep = 'research';
      });
      const documents = h.db.app.get(DocumentRepository);
      await documents.putDocument(run, 'questions', '- which one?\n');

      await h.tick();

      const ended = (await h.runs.findRun('old-1')) as RunEntity;
      expect(storedState(ended)).toMatchObject({ state: 'done', outcome: 'skipped' });
      const stored = await documents.latestDocuments([ended.id], [...OPEN_ITEM_KINDS]);
      expect(openItems(ended, stored, []).map((item) => item.answer)).toEqual([SKIPPED_NOTE]);
      expect(h.stops).toEqual(['stop old-1']);

      await h.tick();
      expect(h.stops).toEqual(['stop old-1']);
    }));

  it('starts the ready tasks in plan order and holds a task until its dependency is merged', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId });
      await h.seedTask(id, 'b', { milestoneId, depends: ['a'] });
      await h.seedTask(id, 'c', { milestoneId });
      await h.tick();
      expect(h.started()).toEqual(['a', 'c']);
      expect(h.starts[0]).toMatchObject({ prompt: 'Do a', projects: ['web'], owner: 'ada' });
      expect((await h.task(id, 'b')).note).toBe('waiting for a');
      await h.tick();
      expect(h.started()).toEqual(['a', 'c']);
    }));

  it('starts a waiting task whose dependency is merged, with no run state read for the merged task', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId, status: 'merged', runKey: 'a-1' });
      await h.seedTask(id, 'b', { milestoneId, depends: ['a'] });

      await h.tick();

      expect(h.started()).toEqual(['b']);
    }));

  it('does not start a task with no files, and starts it on the next pass once its files are saved', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'bare', { milestoneId, files: [] });
      await h.seedTask(id, 'named', { milestoneId });
      await h.tick();
      expect(h.started()).toEqual(['named']);
      expect((await h.task(id, 'bare')).note).toBe('waits for its files');

      await h.backlogs.saveTask({ ...(await h.task(id, 'bare')), files: ['bare.ts'] });
      await h.tick();
      expect(h.started()).toEqual(['named', 'bare']);
    }));

  it('keeps one active milestone before it starts anything: a task of the later of two active milestones does not start', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      const later = (await h.seedMilestone(id, 2)).id as number;
      await h.seedTask(id, 'a', { milestoneId });
      await h.seedTask(id, 'b', { milestoneId: later });
      await h.tick();
      expect(h.started()).toEqual(['a']);
      expect((await h.backlogs.milestones(id)).map((milestone) => milestone.status)).toEqual(['active', 'queued']);
    }));

  it('starts the ready tasks by position within the start rules, whatever order they were added in', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h, 'one', 'ada');
      await h.seedTask(id, 'last', { milestoneId, position: 30 });
      await h.seedTask(id, 'dependent', { milestoneId, position: 1, depends: ['first'] });
      await h.seedTask(id, 'bare', { milestoneId, position: 2, files: [] });
      await h.seedTask(id, 'second', { milestoneId, position: 3 });
      await h.seedTask(id, 'first', { milestoneId, position: 20 });
      await h.tick();
      // The dependent is first by position but waits for `first`, and the task with no files never starts.
      expect(h.started()).toEqual(['second', 'first', 'last']);
      expect((await h.task(id, 'dependent')).note).toBe('waiting for first');
      expect((await h.task(id, 'bare')).note).toBe('waits for its files');
    }));

  it('does not start a task of a later milestone before the active one, whatever its position', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      const later = (await h.seedMilestone(id, 2)).id as number;
      await h.seedTask(id, 'early', { milestoneId: later, position: 1 });
      await h.seedTask(id, 'now', { milestoneId, position: 9 });
      await h.tick();
      expect(h.started()).toEqual(['now']);
    }));

  it('starts nothing behind a blocked task', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId });
      await h.seedTask(id, 'b', { milestoneId, depends: ['a'] });
      await h.tick();
      await h.moveRun(h.starts[0].key, { status: 'failed', currentStep: 'implement' });
      await h.tick();
      expect(h.started()).toEqual(['a']);
      expect(await h.task(id, 'a')).toMatchObject({ status: 'blocked' });
      expect((await h.task(id, 'b')).note).toBe('waiting for a, which is blocked');
    }));

  it('starts the tasks of a red repository as those of a green one', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      h.setMain('server');
      h.setMain('web', 'red');
      await h.seedTask(id, 'web-task', { milestoneId });
      await h.seedTask(id, 'server-task', { milestoneId, repositories: ['server'] });
      await h.seedTask(id, 'both', { milestoneId, repositories: ['web', 'server'] });
      await h.tick();
      expect(h.started()).toEqual(['web-task', 'server-task', 'both']);
    }));

  it('starts a task on a main whose new head has no pipeline yet', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId });
      h.setMain('web', 'no-pipeline');
      await h.tick();
      expect(h.started()).toEqual(['a']);
      expect((await h.task(id, 'a')).note).toBe('');
    }));

  it('reads the CI of an ended main once over two passes while its head stays', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId });
      h.setMain('web', 'green');
      await h.tick();
      const reads = (name: string) => h.fake.calls.filter((call) => call.name === name).length;
      const ciBefore = reads('readBranchPipeline');

      await h.tick();

      expect(reads('readBranchPipeline')).toBe(ciBefore);
      expect(reads('readDefaultHead')).toBeGreaterThan(1);
    }));

  it('starts a task while its main cannot be read, and records the main as unreadable on the start', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId });
      h.fake.hostDown('2026-11-12T10:05:00Z');
      await h.tick();
      expect(h.started()).toEqual(['a']);
      expect(h.starts[0]?.mains).toEqual([{ repository: 'web', state: 'unreadable' }]);
    }));

  it('starts a run now task whose depends are merged on a red main and on a pending main', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      h.setMain('web', 'red');
      await h.seedTask(id, 'dep', { milestoneId, status: 'merged' });
      await h.seedTask(id, 'now', { milestoneId, runNow: true, depends: ['dep'] });
      await h.seedTask(id, 'later', { milestoneId, runNow: true, depends: ['now'] });
      await h.tick();
      expect(h.started()).toEqual(['now']);
      await h.backlogs.saveTask({ ...(await h.task(id, 'now')), status: 'merged' });
      h.setMain('web', 'no-pipeline');
      await h.tick();
      expect(h.started()).toEqual(['now', 'later']);
    }));

  it('starts a run now task of an active milestone on a red main, and the same task without run now', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      h.setMain('web', 'red');
      await h.seedTask(id, 'now', { milestoneId, runNow: true });
      await h.seedTask(id, 'own', { milestoneId });
      await h.tick();
      expect(h.started()).toEqual(['now', 'own']);
    }));

  it('hands the start the state of main it read in each repository of the task', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      h.setMain('web', 'red');
      await h.seedTask(id, 'now', { milestoneId, runNow: true });
      await h.tick();
      expect(h.starts[0]?.mains).toEqual([{ repository: 'web', state: 'red' }]);
    }));

  it('starts a fixes_main task on its red main while every other task of that repository waits', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      h.setMain('web', 'red');
      await h.seedTask(id, 'other', { milestoneId });
      await h.seedTask(id, 'fix', { milestoneId, fixesMain: 'web' });
      await h.tick();
      expect(h.started()).toEqual(['fix']);
      expect((await h.task(id, 'other')).note).toBe('waits for fix, which fixes the main of web');
    }));

  it('starts a run now task behind its dependencies and follows its status while the milestone is proposed', () =>
    withBacklogHarness(async (h) => {
      h.setMain('web');
      const backlog = await h.seedBacklog('one');
      const id = backlog.id as number;
      const proposed = await h.seedMilestone(id, 2, 'proposed');
      await h.seedTask(id, 'dep', { milestoneId: proposed.id });
      await h.seedTask(id, 'now', { milestoneId: proposed.id, runNow: true, depends: ['dep'] });
      await h.tick();
      expect(h.started()).toEqual([]);
      await h.backlogs.saveTask({ ...(await h.task(id, 'dep')), status: 'merged' });
      await h.tick();
      expect(h.started()).toEqual(['now']);
      await h.moveRun(h.starts[0].key, { status: 'running', currentStep: 'implement' });
      await h.tick();
      expect((await h.task(id, 'now')).status).toBe('running');
    }));

  it('does not start a started task again when its milestone becomes active', () =>
    withBacklogHarness(async (h) => {
      h.setMain('web');
      const backlog = await h.seedBacklog('one');
      const id = backlog.id as number;
      const milestone = await h.seedMilestone(id, 1, 'proposed');
      await h.seedTask(id, 'now', { milestoneId: milestone.id, runNow: true });
      await h.tick();
      await h.backlogs.saveMilestone({ ...milestone, status: 'active' });
      await h.tick();
      expect(h.started()).toEqual(['now']);
    }));

  it('does not start a task twice when its start timed out, also after a restart', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId });
      h.startMode('timeout');
      await h.tick();
      const stored = await h.task(id, 'a');
      expect(stored.runKey).toMatch(/^a-/);
      expect(stored.note).toBe('could not start: start request timed out; next try on the next tick');
      h.restart();
      await h.tick();
      expect(h.started()).toEqual(['a']);
      expect((await h.task(id, 'a')).note).toBe('');
    }));

  it('starts a stored key that the server does not know once again, with the same key, on a red main', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      const saved = await h.seedTask(id, 'a', { milestoneId });
      h.startMode('lost');
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({
        runKey: null,
        note: 'could not start: start request failed; next try on the next tick',
      });
      h.startMode('ok');
      h.fake.setHead('acme/web', 'acme/web-head-red');
      h.setMain('web', 'red');
      await h.tick();
      expect(h.starts.map((start) => start.key)).toEqual([saved.key, saved.key]);
      expect(await h.task(id, 'a')).toMatchObject({ runKey: saved.key, note: '' });
      await h.tick();
      expect(h.starts).toHaveLength(2);
    }));

  it('starts the row the task already is with its title, its key and its files owner', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      const saved = await h.seedTask(id, 'a', { milestoneId, title: 'The title' });
      const rows = async () => (await h.runs.listRuns()).length;
      const before = await rows();
      await h.tick();
      expect(h.starts).toEqual([
        {
          key: saved.key,
          revision: 0,
          title: 'The title',
          prompt: 'Do a',
          projects: ['web'],
          owner: 'ada',
          from: saved.attachmentsOwner,
          files: [],
          mains: [{ repository: 'web', state: 'green' }],
        },
      ]);
      expect(await rows()).toBe(before);
      expect(await h.task(id, 'a')).toMatchObject({ runKey: saved.key, attachmentsOwner: saved.attachmentsOwner });
    }));

  it('starts nothing for a paused backlog', () =>
    withBacklogHarness(async (h) => {
      h.setMain('web');
      const backlog = await h.seedBacklog('one', { paused: true });
      const milestone = await h.seedMilestone(backlog.id as number, 1);
      await h.seedTask(backlog.id as number, 'a', { milestoneId: milestone.id });
      await h.tick();
      expect(h.started()).toEqual([]);
      expect(h.fake.calls).toEqual([]);
    }));

  it('reads the pause flag of a backlog only when it has a note to write or a task to start', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId, runKey: 'a-1' });
      await h.tick();
      const meter = meterDatabase(h.db.app.get(DataSource));
      const flagReads = (sources: string[]) =>
        sources.filter((text) => /FROM "backlogs" "BacklogEntity" WHERE .*"BacklogEntity"."id" = \$1/s.test(text))
          .length;

      const quiet = await meter.measure(() => h.tick());
      await h.seedTask(id, 'b', { milestoneId });
      const acting = await meter.measure(() => h.tick());

      expect(flagReads(quiet.sources)).toBe(0);
      expect(flagReads(acting.sources)).toBeGreaterThan(0);
      expect(h.starts.map((start) => start.key)).toContain((await h.task(id, 'b')).key);
    }));

  /** What a person's change of the task's files does: it claims the task's revision, then saves the change. */
  async function change(h: BacklogHarness, id: number, patch: { files?: string[] }) {
    const current = await h.task(id, 'a');
    await h.backlogs.claimTasks([{ id: current.id as number, expectedRevision: current.revision as number }]);
    await h.backlogs.saveTask({ ...current, ...patch });
  }

  describe('a task changed after the pass read it', () => {
    it('starts no task that a person skipped after the pass read it, and keeps the skip', () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        await h.seedTask(id, 'a', { milestoneId });
        const stop = h.scheduler().afterEvents(async () => void (await h.actions.skipTask('ada', 'one', 'a')));
        await h.tick();
        stop();

        expect(h.started()).toEqual([]);
        expect(await h.task(id, 'a')).toMatchObject({ status: 'skipped', runKey: null });
      }));

    it("starts no task that the planner's turn skipped after the pass read it, and keeps the skip", () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        await h.seedTask(id, 'a', { milestoneId });
        // A turn skips inside its own transaction; the run stays planned until a later pass ends it.
        const skipInTurn = () =>
          h.backlogs.transaction(async (writers) => {
            await h.actions.skipTask('ada', 'one', 'a', { turn: 'turn-1', writers, afterCommit: [] });
          });
        const stop = h.scheduler().afterEvents(skipInTurn);
        await h.tick();
        stop();

        expect(h.started()).toEqual([]);
        expect(await h.task(id, 'a')).toMatchObject({ status: 'skipped' });
      }, 0));

    it('writes no note over a skip a person saved after the pass read the task', () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        await h.seedTask(id, 'a', { milestoneId });
        const stop = h.scheduler().afterEvents(async () => void (await h.actions.skipTask('ada', 'one', 'a')));
        // No place is free, so the pass has a note to write for the task.
        await h.tick();
        stop();

        expect(h.started()).toEqual([]);
        expect(await h.task(id, 'a')).toMatchObject({ status: 'skipped', note: '' });
      }, 0));

    it('writes no note over the files a person saved after the pass read the task', () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        await h.seedTask(id, 'a', { milestoneId });
        const stop = h.scheduler().afterEvents(() => change(h, id, { files: ['edited.ts'] }));
        // No place is free, so the pass has a note to write for the task.
        await h.tick();
        stop();

        expect(await h.task(id, 'a')).toMatchObject({ files: ['edited.ts'] });
      }, 0));
  });

  describe('the tasks a pass writes a note for or starts', () => {
    /** The statements of one pass over `count` ready tasks: with no free place each gets a note, else each starts. */
    async function statementsOf(count: number, places: number): Promise<string[]> {
      let sources: string[] = [];
      await withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        for (let index = 0; index < count; index++) await h.seedTask(id, `task-${index}`, { milestoneId });
        await backgroundWork.settled();
        const pass = async () => {
          await h.tick();
          await backgroundWork.settled();
        };
        sources = (await meterDatabase(h.db.app.get(DataSource)).measure(pass)).sources;
        const last = await h.task(id, `task-${count - 1}`);
        if (places === 0) expect(last.note).toBe(placeWaitNote(0));
        else expect(last.runKey).not.toBeNull();
      }, places);
      return sources;
    }
    const reads = (sources: string[]) => sources.filter((text) => /^\s*select/i.test(text));
    const noteWrites = (sources: string[]) => sources.filter((text) => /^\s*update "runs"/i.test(text));

    it('are not read again for each note a pass writes: a note is one write and no read', async () => {
      const few = await statementsOf(2, 0);
      const many = await statementsOf(6, 0);
      expect(reads(many)).toEqual(reads(few));
      expect(noteWrites(many).length - noteWrites(few).length).toBe(4);
    });

    it('are not read again for each task a pass starts', async () => {
      const edges = (sources: string[]) => sources.filter((text) => /FROM "run_dependencies"/.test(text));
      expect(edges(await statementsOf(3, 3)).length).toBe(edges(await statementsOf(1, 3)).length);
    });

    it('start only while they hold the revision the pass read', () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        await h.seedTask(id, 'a', { milestoneId });
        const stop = h.scheduler().afterEvents(() => change(h, id, { files: ['edited.ts'] }));
        await h.tick();
        stop();

        expect(h.started()).toEqual([]);
        expect(await h.task(id, 'a')).toMatchObject({ runKey: null, files: ['edited.ts'] });
      }));
  });

  describe('a backlog paused after the pass read the backlogs', () => {
    it('starts nothing for a backlog that a listener pauses after the pass read it, and leaves the task planned with no note', () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        await h.seedTask(id, 'a', { milestoneId });
        const stop = h.scheduler().afterEvents(() => h.setPaused('one', true));
        await h.tick();
        expect(h.started()).toEqual([]);
        expect(await h.task(id, 'a')).toMatchObject({ runKey: null, note: '' });
        stop();

        await h.setPaused('one', false);
        await h.tick();
        expect(h.started()).toEqual(['a']);
      }));

    it('leaves the task planned, with no failure note and its files where they are, when the pause lands inside the start', () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        const saved = await h.seedTask(id, 'a', { milestoneId, attachmentsOwner: 'draft-owner' });
        h.startMode('pause');
        await h.tick();
        expect(h.started()).toEqual([]);
        expect(await h.task(id, 'a')).toMatchObject({ runKey: null, note: '', attachmentsOwner: 'draft-owner' });
        expect(isPlannedRun((await h.runs.findRun(saved.key)) as RunEntity)).toBe(true);

        h.startMode('ok');
        await h.setPaused('one', false);
        await h.tick();
        expect(h.started()).toEqual(['a']);
        expect(await h.task(id, 'a')).toMatchObject({ runKey: saved.key, attachmentsOwner: 'draft-owner' });
      }));
  });

  it('makes no host call when there is no backlog', () =>
    withBacklogHarness(async (h) => {
      h.setMain('web');
      await h.tick();
      expect(h.fake.calls).toEqual([]);
    }));

  it('reads each main once per tick, however many tasks touch it', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      for (const slug of ['a', 'b']) await h.seedTask(id, slug, { milestoneId });
      await h.tick();
      expect(h.fake.calls.filter((call) => call.name === 'readDefaultHead')).toHaveLength(1);
    }));

  describe('on the timer', () => {
    beforeEach(() =>
      // Only the timers are faked: the database answers on the real turns of the event loop.
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'Date', 'performance', 'queueMicrotask'],
      }),
    );
    afterEach(() => jest.useRealTimers());

    it('runs a pass every RECONCILE_MS until the module is destroyed', () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        const scheduler = h.scheduler();
        scheduler.schedule();
        await h.seedTask(id, 'a', { milestoneId });
        await jest.advanceTimersByTimeAsync(h.db.config.env.RECONCILE_MS);
        // The timer's pass is work of the scheduler's owner from the moment the timer starts it: the register waits for it.
        await backgroundWork.settled();
        expect(h.started()).toEqual(['a']);
        await scheduler.onModuleDestroy();
        await h.seedTask(id, 'b', { milestoneId });
        await jest.advanceTimersByTimeAsync(h.db.config.env.RECONCILE_MS * 3);
        expect(h.started()).toEqual(['a']);
      }));
  });
});

describe('BacklogScheduler run keys and requirement cycles', () => {
  it('gives each of two backlogs that start the same slug at the same time its own run', () =>
    withBacklogHarness(async (h) => {
      const first = await activeBacklog(h, 'one');
      const second = await activeBacklog(h, 'two');
      await h.seedTask(first.id, 'setup', { milestoneId: first.milestoneId });
      await h.seedTask(second.id, 'setup', { milestoneId: second.milestoneId });
      await h.tick();
      const keys = [(await h.task(first.id, 'setup')).runKey, (await h.task(second.id, 'setup')).runKey] as string[];
      expect(new Set(keys).size).toBe(2);
      expect(keys[1]).toMatch(/--2$/);
      await h.moveRun(keys[0], { status: 'failed', currentStep: 'implement' });
      await h.tick();
      expect(await h.task(first.id, 'setup')).toMatchObject({ status: 'blocked' });
      expect(await h.task(second.id, 'setup')).not.toMatchObject({ status: 'blocked' });
    }));

  it('shows a stored cycle through requirements on its tasks and starts none of them', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId, covers: ['M1.R1'], depends: ['M1.R2'] });
      await h.seedTask(id, 'b', { milestoneId, covers: ['M1.R2'], depends: ['M1.R1'] });
      await h.tick();
      await h.tick();
      expect(h.started()).toEqual([]);
      expect(await h.task(id, 'a')).toMatchObject({
        status: 'waiting',
        note: 'waits in a cycle: a -> M1.R2 (b) -> M1.R1 (a)',
      });
      expect(await h.task(id, 'b')).toMatchObject({
        status: 'waiting',
        note: 'waits in a cycle: b -> M1.R1 (a) -> M1.R2 (b)',
      });
    }));

  it('starts a task that depends on a requirement it covers itself', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId, covers: ['M1.R1'], depends: ['M1.R1'] });
      await h.tick();
      expect(h.started()).toEqual(['a']);
    }));

  it('holds the dependents of a merged task until a finished turn has read its merge, then starts them', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId, status: 'merged' });
      await h.seedTask(id, 'b', { milestoneId, depends: ['a'] });
      await h.backlogs.recordEvent(id, 'task-merged:a', 'task-merged', { slug: 'a' });
      await h.tick();
      expect(h.started()).toEqual([]);
      expect((await h.task(id, 'b')).note).toBe('waits for the planner to read the merge of a');

      const chat = h.db.app.get(BacklogChatRepository);
      const base = { backlogId: id, reason: '', nextTryAt: null, createdAt: h.db.clock.iso() };
      await chat.saveTurn({ ...base, turnKey: 'turn-1', status: 'running' });
      await chat.takeInto(id, 'turn-1');
      await h.tick();
      expect(h.started()).toEqual([]);

      await chat.saveTurn({ ...(await chat.findTurn('turn-1')), ...base, turnKey: 'turn-1', status: 'done' });
      await h.tick();
      expect(h.started()).toEqual(['b']);
    }));

  it("starts a dependent of a merged task while main's CI still runs, and holds the next merge for a green main", () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId, runKey: 'a-1' });
      await h.seedTask(id, 'c', { milestoneId, runKey: 'c-1' });
      await h.seedTask(id, 'b', { milestoneId, depends: ['a'] });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      await h.seedDoneRun('c-1', [{ repo: 'web', iid: 6 }]);
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged' });
      expect(await h.task(id, 'c')).toMatchObject({ merged: {}, note: 'waits for a green main of web' });

      h.setMain('web', 'no-pipeline');
      const chat = h.db.app.get(BacklogChatRepository);
      const base = { backlogId: id, reason: '', nextTryAt: null, createdAt: h.db.clock.iso() };
      await chat.saveTurn({ ...base, turnKey: 'turn-1', status: 'running' });
      await chat.takeInto(id, 'turn-1');
      await chat.saveTurn({ ...(await chat.findTurn('turn-1')), ...base, turnKey: 'turn-1', status: 'done' });
      await h.tick();
      expect(h.started()).toEqual(['b']);
      expect(await h.task(id, 'c')).toMatchObject({ merged: {}, note: 'waits for a green main of web' });

      h.setMain('web');
      await h.tick();
      expect(await h.task(id, 'c')).toMatchObject({ status: 'merged' });
    }));

  it('calls a listener at the end of each events pass until it is removed', () =>
    withBacklogHarness(async (h) => {
      await activeBacklog(h);
      const calls: string[] = [];
      const stop = h.scheduler().afterEvents(async () => {
        calls.push('pass');
      });
      await h.tick();
      await h.tick();
      stop();
      await h.tick();
      expect(calls).toEqual(['pass', 'pass']);
    }));

  it('resumes the removal of a backlog marked for deletion on the pass, and gives its place to the next backlog', () =>
    withBacklogHarness(async (h) => {
      const one = await activeBacklog(h, 'one');
      const two = await activeBacklog(h, 'two');
      await h.seedTask(one.id, 'a', { milestoneId: one.milestoneId });
      await h.seedTask(two.id, 'b', { milestoneId: two.milestoneId });
      await h.deletes.mark('ada', 'one');

      await h.tick();
      await backgroundWork.settled();

      expect(h.started()).toEqual(['b']);
      expect(await h.backlogs.storedBacklog('one')).toBeNull();
    }, 1));

  describe('a pass that fails', () => {
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }));
    afterEach(() => jest.useRealTimers());

    it('sets the failure, keeps the first since, rejects with the error and is cleared by a pass that works', () =>
      withBacklogHarness(async (h) => {
        const { id, milestoneId } = await activeBacklog(h);
        await h.seedTask(id, 'a', { milestoneId });
        const broken = jest
          .spyOn(h.backlogs, 'storedBacklogs')
          .mockRejectedValue(new Error('proof.join is not a function'));
        expect(h.health.current()).toBeNull();

        await expect(h.tick()).rejects.toThrow('proof.join is not a function');
        const first = h.health.current();
        expect(first?.message).toBe(`backlog pass failed: proof.join is not a function (${first?.errorId})`);
        expect(first?.since).toBe(h.db.clock.iso());

        jest.advanceTimersByTime(60_000);
        await expect(h.tick()).rejects.toThrow('proof.join is not a function');
        const second = h.health.current();
        expect(second?.since).toBe(first?.since);
        expect(second?.errorId).not.toBe(first?.errorId);

        broken.mockRestore();
        await h.tick();
        expect(h.health.current()).toBeNull();
        expect(h.started()).toEqual(['a']);
      }));
  });

  it('goes on with the pass when a listener fails', () =>
    withBacklogHarness(async (h) => {
      const { id, milestoneId } = await activeBacklog(h);
      await h.seedTask(id, 'a', { milestoneId });
      h.scheduler().afterEvents(() => Promise.reject(new Error('listener broke')));
      await h.tick();
      expect(h.started()).toEqual(['a']);
    }));
});
