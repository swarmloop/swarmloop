import { seedTurnCall } from '../../history/agent-calls/agent-call.spec-helpers';
import type { OperationReport } from '../../core/runtime/operation';
import { judge } from '../../history/database/query-budget';
import { writeRunState } from '../../history/run-state';
import { emptyChange } from '../../live/change';
import type { BacklogChange, LiveChange } from '../../live/change';
import {
  withActions,
  task,
  tasksOf,
  startRun,
  type Harness,
} from '../../pipeline/backlog/actions/task-actions.spec-helpers';
import { reportOf } from '../../testing/query-count.spec-helpers';
import { BacklogBriefs } from './backlog-briefs';
import { BacklogLive } from './backlog-live';

/** What the hub heard while `body` wrote: the batch the gateway would hand to the live side. */
async function heard(
  harness: Harness,
  body: () => Promise<void>,
): Promise<{ changes: LiveChange[]; backlogChanges: BacklogChange[] }> {
  const batch = { changes: [] as LiveChange[], backlogChanges: [] as BacklogChange[] };
  const stops = [
    harness.hub.onChanged((change) => batch.changes.push(change)),
    harness.hub.onBacklogChanged((change) => batch.backlogChanges.push(change)),
  ];
  try {
    await body();
  } finally {
    stops.forEach((stop) => stop());
  }
  return batch;
}

function liveOf(harness: Harness): BacklogLive {
  return new BacklogLive(
    harness.queries,
    harness.backlogs,
    new BacklogBriefs(harness.runs, harness.documents, harness.backlogs),
    harness.hub,
  );
}

describe('BacklogLive', () => {
  it("sends one event with only the tasks a person's write added and the summary", () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('old')]);

      const batch = await heard(harness, () =>
        harness.actions.addTasks('ada', 'shop', [task('one'), task('two')]).then(() => undefined),
      );
      const events = await liveOf(harness).parts(batch);

      expect(events).toHaveLength(1);
      expect(events[0].backlog).toBe('shop');
      expect(events[0].items?.tasks.changed.map((row) => row.slug)).toEqual(['one', 'two']);
      expect(events[0].items?.descriptions.map((detail) => detail.slug)).toEqual(['one', 'two']);
      expect(events[0].items).toMatchObject({ decisions: [], events: expect.any(Array), tasks: { removed: [] } });
      expect(events[0].summaries).toEqual(await harness.queries.summaryChange('shop'));
      expect(events[0].message).toBeUndefined();
    }));

  it('sends several writes of one batch to one backlog as one event', () =>
    withActions(async (harness) => {
      const batch = await heard(harness, async () => {
        await harness.actions.addTasks('ada', 'shop', [task('one')]);
        await harness.actions.addTasks('ada', 'shop', [task('two')]);
        await harness.actions.recordDecision('ada', 'shop', { text: 'Use SQLite' });
      });

      const events = await liveOf(harness).parts(batch);

      expect(events).toHaveLength(1);
      expect(events[0].items?.tasks.changed.map((row) => row.slug)).toEqual(['one', 'two']);
      expect(events[0].items?.decisions.map((decision) => decision.text)).toEqual(['Use SQLite']);
      expect(events[0].items?.lastDecisionId).toBe(events[0].items?.decisions[0].id);
    }));

  it("a deleted milestone leaves the items part's order, and its tasks are removed", () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Two', goal: '' });
      await harness.actions.addTasks('ada', 'shop', [task('keep', { milestone: 1 }), task('gone', { milestone: 2 })]);

      const batch = await heard(harness, () => harness.actions.deleteMilestone('ada', 'shop', 2).then(() => undefined));
      const [event] = await liveOf(harness).parts(batch);

      expect(event.items?.milestones.order).toEqual(['1']);
      expect(event.items?.tasks).toMatchObject({ removed: ['gone'], order: ['keep'] });
    }));

  it("sends the decision a planner's turn recorded and the count, with no task row", () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('one')]);

      const batch = await heard(harness, () =>
        harness.backlogs.transaction(async (writers) => {
          await harness.actions.recordDecision(
            'ada',
            'shop',
            { text: 'Ship it' },
            { turn: 'turn-1', writers, afterCommit: [] },
          );
        }),
      );
      const [event] = await liveOf(harness).parts(batch);

      expect(event.items).toMatchObject({ tasks: { changed: [] }, descriptions: [] });
      expect(event.items?.decisions).toMatchObject([{ text: 'Ship it', who: 'ada' }]);
      expect(event.items?.lastDecisionId).toBe(event.items?.decisions[0].id);
      expect(event.items?.events).toHaveLength(1);
    }));

  it('sends the id of a line that ended, also when its end is batched with another write of the backlog', () =>
    withActions(async (harness) => {
      await harness.actions.recordDecision('ada', 'shop', { text: 'Use SQLite' });
      const backlogId = (await harness.backlogs.findBacklog('shop')) as { id: number };
      const [line] = await harness.backlogs.decisions(backlogId.id);

      const batch = await heard(harness, async () => {
        await harness.backlogs.endDecisions(
          backlogId.id,
          { ids: [line.id as number] },
          'replaced',
          '2026-12-30T10:00:00.000Z',
        );
        await harness.actions.addTasks('ada', 'shop', [task('one')]);
      });
      const events = await liveOf(harness).parts(batch);

      expect(events).toHaveLength(1);
      expect(events[0].items?.endedDecisions).toEqual([line.id]);
      expect(events[0].items?.decisions).toEqual([]);
    }));

  it('sends the paused flag and the summary for a pause', () =>
    withActions(async (harness) => {
      const batch = await heard(harness, () => harness.actions.pause('ada', 'shop').then(() => undefined));
      const [event] = await liveOf(harness).parts(batch);

      expect(event.items?.own).toEqual({
        repositories: ['web', 'server'],
        readOnly: [],
        mergeMode: 'green',
        paused: true,
      });
      expect(event.summaries?.changed[0].paused).toBe(true);
      expect(event.items).toMatchObject({ tasks: { changed: [] }, milestones: { changed: [] } });
    }));

  it('sends the list the removal of a backlog marked for deletion, and leaves its name out of the order', () =>
    withActions(async (harness) => {
      const batch = await heard(harness, () => harness.actions.deleteBacklog('ada', 'shop').then(() => undefined));
      const [event] = await liveOf(harness).parts(batch);

      expect(event.backlog).toBe('shop');
      expect(event.items).toBeUndefined();
      expect(event.summaries).toEqual({ changed: [], removed: ['shop'], order: expect.not.arrayContaining(['shop']) });
    }));

  it("sends the milestone and the summary with a planner turn's cost, as a reload shows them", () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      const backlog = (await harness.backlogs.findBacklog('shop')) as { id: number };
      const [milestone] = await harness.backlogs.milestones(backlog.id);
      await harness.chat.saveTurn({
        backlogId: backlog.id,
        turnKey: 'turn-1',
        status: 'done',
        reason: '',
        nextTryAt: null,
        createdAt: '2026-11-12T10:00:00Z',
        milestoneId: milestone.id,
        usd: 0,
      });
      await seedTurnCall(harness.calls, { turnKey: 'turn-1', usd: 2.5 });
      const change = { ...emptyChange('shop'), milestones: [milestone.number] };
      const [event] = await liveOf(harness).parts({ changes: [], backlogChanges: [change] });

      expect(event.items?.milestones.changed.map((item) => [item.number, item.cost.plannerUsd])).toEqual([[1, 2.5]]);
      expect(event.items?.tasks.changed).toEqual([]);
      expect(event.summaries).toEqual(await harness.queries.summaryChange('shop'));
    }));

  it('sends no event for a batch that touches no backlog', () =>
    withActions(async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('one')]);

      expect(
        await liveOf(harness).parts({
          changes: [{ kind: 'run', key: 'elsewhere', columns: ['state'] }],
          backlogChanges: [],
        }),
      ).toEqual([]);
    }));

  describe('a run change of a task run', () => {
    async function twoStarted(harness: Harness): Promise<[string, string]> {
      await harness.actions.addTasks('ada', 'shop', [task('one'), task('two')]);
      const [one, two] = await tasksOf(harness);
      await startRun(harness, one.key);
      await startRun(harness, two.key);
      return [one.key, two.key];
    }

    it("sends the row of that task from its run's figures, and no other row", () =>
      withActions(async (harness) => {
        const [one] = await twoStarted(harness);

        const batch = await heard(harness, () =>
          harness.runs.change(one, (run) => writeRunState(run, { status: 'running' })).then(() => undefined),
        );
        const [event] = await liveOf(harness).parts(batch);

        const view = await harness.queries.view('shop', 'all');
        expect(event.items?.tasks.changed).toEqual(view.tasks.filter((row) => row.slug === 'one'));
        expect(event.summaries).toEqual(await harness.queries.summaryChange('shop'));
      }));

    it('sends the brief of the run when its prompt changed, and not otherwise', () =>
      withActions(async (harness) => {
        const [one] = await twoStarted(harness);

        const state = await heard(harness, () =>
          harness.runs
            .change(one, (run) => {
              run.agentCalls += 1;
            })
            .then(() => undefined),
        );
        const prompt = await heard(harness, () =>
          harness.runs
            .change(one, (run) => {
              run.prompt = 'Do it differently';
            })
            .then(() => undefined),
        );
        const [stateEvent] = await liveOf(harness).parts(state);
        const [promptEvent] = await liveOf(harness).parts(prompt);

        expect(stateEvent.items?.briefs).toEqual({});
        expect(Object.keys(promptEvent.items?.briefs ?? {})).toEqual([one]);
        expect(promptEvent.items?.briefs[one]).toMatchObject({ task: { backlog: 'shop', slug: 'one' } });
      }));

    it('sends the brief of a planned task whose run starts, now not planned', () =>
      withActions(async (harness) => {
        await harness.actions.addTasks('ada', 'shop', [task('one')]);
        const [one] = await tasksOf(harness);

        const batch = await heard(harness, () => startRun(harness, one.key));
        const [event] = await liveOf(harness).parts(batch);

        expect(event.items?.briefs[one.key]).toMatchObject({ planned: false });
      }));

    it('sends the brief with a later instruction when its document is stored', () =>
      withActions(async (harness) => {
        const [one] = await twoStarted(harness);
        const run = (await harness.runs.findRun(one))!;

        const batch = await heard(harness, () =>
          harness.documents.putDocument(run, 'instructions:implement', 'Also add tests', 'ada'),
        );
        const [event] = await liveOf(harness).parts(batch);

        expect(event.items?.briefs[one].instructions).toMatchObject([{ text: 'Also add tests', by: 'ada' }]);
      }));
  });

  describe('the merge requests of a task row', () => {
    const MERGE = 'project: web\niid: 1\nurl: https://host.example/web/1\ndraft: false\n';
    /** The latest-document lookups of a build: merge requests, and an epic's subtask plan the first time it is held. */
    const mergeReads = (sources: string[]) => sources.filter((sql) => sql.includes('asked_kind'));

    /** Builds the event for a batch with one live, so its memory carries over; counts the merge-request reads. */
    async function built(harness: Harness, live: BacklogLive, body: () => Promise<void>) {
      const batch = await heard(harness, body);
      const { result, sources } = await harness.meter.measure(() => live.parts(batch));
      return { event: result[0], reads: mergeReads(sources).length };
    }

    const stepChange = (harness: Harness, key: string) => () =>
      harness.runs
        .change(key, (run) => {
          run.currentStep = run.currentStep === 'checks' ? 'implement' : 'checks';
        })
        .then(() => undefined);

    async function startedOne(harness: Harness) {
      await harness.actions.addTasks('ada', 'shop', [task('one')]);
      const [one] = await tasksOf(harness);
      await startRun(harness, one.key);
      await harness.runs.change(one.key, (run) => {
        run.epicAt = '2026-01-01T00:00:00.000Z';
        writeRunState(run, { status: 'running' });
      });
      return (await harness.runs.findRun(one.key))!;
    }

    it('reads the documents once for a task with none kept, then none for a step change of its subtask', () =>
      withActions(async (harness) => {
        const epic = await startedOne(harness);
        const live = liveOf(harness);
        await harness.documents.putDocument(epic, 'merge_request', MERGE);
        const subtask = await harness.runs.openSubtask('one-a', epic.id, 'a');

        const first = await built(harness, live, stepChange(harness, epic.key));
        const step = await built(harness, live, stepChange(harness, subtask.key));

        expect(first.reads).toBe(2);
        expect(step.reads).toBe(0);
        expect(step.event.items?.tasks.changed).toEqual((await harness.queries.view('shop', 'all')).tasks);
        expect(step.event.items?.tasks.changed[0].mergeRequests).toEqual(['https://host.example/web/1']);
      }));

    it("reads them again for a merge-request document of the task's run or of a subtask", () =>
      withActions(async (harness) => {
        const epic = await startedOne(harness);
        const live = liveOf(harness);
        const subtask = await harness.runs.openSubtask('one-a', epic.id, 'a');
        await built(harness, live, stepChange(harness, epic.key));

        const own = await built(harness, live, () => harness.documents.putDocument(epic, 'merge_request', MERGE));
        const sub = await built(harness, live, () => harness.documents.putDocument(subtask, 'merge_request', MERGE));

        expect(own.reads).toBe(1);
        expect(own.event.items?.tasks.changed).toEqual((await harness.queries.view('shop', 'all')).tasks);
        expect(sub.reads).toBe(1);
        expect(sub.event.items?.tasks.changed).toEqual((await harness.queries.view('shop', 'all')).tasks);
      }));

    it("sends the line of a subtask whose step changed, with the order of the epic's lines, and none for the epic's own change", () =>
      withActions(async (harness) => {
        const epic = await startedOne(harness);
        const live = liveOf(harness);
        const subtask = await harness.runs.openSubtask('one-a', epic.id, 'a');
        const other = await harness.runs.openSubtask('one-b', epic.id, 'b');

        const sub = await built(harness, live, stepChange(harness, subtask.key));
        const own = await built(harness, live, stepChange(harness, epic.key));

        const lines = await harness.queries.subtaskLines('shop', 'one');
        expect(sub.event.items?.subtasks).toEqual({
          one: {
            changed: lines.filter((line) => line.runKey === subtask.key),
            removed: [],
            order: [subtask.key, other.key],
          },
        });
        expect(own.event.items?.subtasks).toEqual({});
      }));

    it('shows a merge request stored while no batch was handed to it, on the next row after a step change', () =>
      withActions(async (harness) => {
        const epic = await startedOne(harness);
        const live = liveOf(harness);
        await built(harness, live, stepChange(harness, epic.key));

        // No socket is connected: the batch of this write never reaches BacklogLive.parts.
        await heard(harness, () => harness.documents.putDocument(epic, 'merge_request', MERGE));
        const next = await built(harness, live, stepChange(harness, epic.key));

        expect(next.event.items?.tasks.changed[0].mergeRequests).toEqual(['https://host.example/web/1']);
        expect(next.event.items?.tasks.changed).toEqual((await harness.queries.view('shop', 'all')).tasks);
      }));

    it('builds the row whole, merge requests read again, for a write to the task', () =>
      withActions(async (harness) => {
        const epic = await startedOne(harness);
        const live = liveOf(harness);
        await harness.documents.putDocument(epic, 'merge_request', MERGE);
        await built(harness, live, stepChange(harness, epic.key));

        const write = await built(harness, live, async () => {
          await harness.actions.mergeTask('ada', 'shop', 'one');
        });

        expect(write.reads).toBe(1);
        expect(write.event.items?.tasks.changed).toEqual((await harness.queries.view('shop', 'all')).tasks);
      }));
  });

  describe('the task order', () => {
    /** Counts the reads of the task order and tells the hub's listeners of nothing else. */
    function slugReads(harness: Harness): { count: () => number } {
      const read = harness.backlogs.taskSlugs.bind(harness.backlogs);
      let reads = 0;
      harness.backlogs.taskSlugs = (id) => {
        reads += 1;
        return read(id);
      };
      return { count: () => reads };
    }

    async function startedTwo(harness: Harness): Promise<string> {
      await harness.actions.addTasks('ada', 'shop', [task('one'), task('two')]);
      const [one, two] = await tasksOf(harness);
      await startRun(harness, one.key);
      await startRun(harness, two.key);
      return one.key;
    }

    const stepChange = (harness: Harness, key: string) => () =>
      harness.runs
        .change(key, (run) => {
          run.currentStep = run.currentStep === 'checks' ? 'implement' : 'checks';
        })
        .then(() => undefined);

    /** Builds the next event of one live and gives its task order and how many times the order was read for it. */
    async function orderOf(
      harness: Harness,
      live: BacklogLive,
      reads: { count: () => number },
      body: () => Promise<void>,
    ) {
      const batch = await heard(harness, body);
      const before = reads.count();
      const [event] = await live.parts(batch);
      return { order: event.items?.tasks.order, read: reads.count() - before };
    }

    it('reads the order for the first event and keeps it for a run change of a task run', () =>
      withActions(async (harness) => {
        const key = await startedTwo(harness);
        const live = liveOf(harness);
        const reads = slugReads(harness);

        const first = await orderOf(harness, live, reads, stepChange(harness, key));
        const again = await orderOf(harness, live, reads, stepChange(harness, key));

        expect(first).toEqual({ order: ['one', 'two'], read: 1 });
        expect(again).toEqual({ order: ['one', 'two'], read: 0 });
      }));

    it("reads it again for a person's write that adds, moves or deletes a task", () =>
      withActions(async (harness) => {
        const key = await startedTwo(harness);
        const live = liveOf(harness);
        const reads = slugReads(harness);
        await orderOf(harness, live, reads, stepChange(harness, key));

        const backlogId = (await harness.backlogs.findBacklog('shop'))!.id as number;
        const added = await orderOf(harness, live, reads, async () => {
          await harness.actions.addTasks('ada', 'shop', [task('three')]);
        });
        const moved = await orderOf(harness, live, reads, async () => {
          await harness.actions.changeTask('ada', 'shop', 'three', { position: 1 });
        });
        const afterMove = await harness.backlogs.taskSlugs(backlogId);
        const deleted = await orderOf(harness, live, reads, async () => {
          await harness.actions.deleteTask('ada', 'shop', 'three');
        });

        expect(added).toEqual({ order: ['one', 'two', 'three'], read: 1 });
        expect(moved.read).toBe(1);
        expect(moved.order).toEqual(afterMove);
        expect(deleted).toEqual({ order: ['one', 'two'], read: 1 });
      }));

    it('reads it again for a milestone write', () =>
      withActions(async (harness) => {
        const key = await startedTwo(harness);
        const live = liveOf(harness);
        const reads = slugReads(harness);
        await orderOf(harness, live, reads, stepChange(harness, key));

        const written = await orderOf(harness, live, reads, async () => {
          harness.hub.backlogChanged({ ...emptyChange('shop'), milestones: [1] });
        });

        expect(written.read).toBe(1);
      }));

    it('reads it again after a write that no event was asked for in between', () =>
      withActions(async (harness) => {
        const key = await startedTwo(harness);
        const live = liveOf(harness);
        const reads = slugReads(harness);
        await orderOf(harness, live, reads, stepChange(harness, key));
        await harness.actions.addTasks('ada', 'shop', [task('three')]);

        const next = await orderOf(harness, live, reads, stepChange(harness, key));

        expect(next).toEqual({ order: ['one', 'two', 'three'], read: 1 });
      }));

    it('reads it again after a run was removed', () =>
      withActions(async (harness) => {
        const key = await startedTwo(harness);
        const live = liveOf(harness);
        const reads = slugReads(harness);
        await orderOf(harness, live, reads, stepChange(harness, key));
        harness.hub.changed({ kind: 'removed', key: 'gone' });

        const next = await orderOf(harness, live, reads, stepChange(harness, key));

        expect(next.read).toBe(1);
      }));
  });

  describe('the reads of a run change', () => {
    /** A milestone of `count` tasks, the first one started, and a live whose memory holds a first status change of it. */
    async function warmed(harness: Harness, count: number) {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      const slugs = Array.from({ length: count }, (_, index) => `t${index}`);
      await harness.actions.addTasks(
        'ada',
        'shop',
        slugs.map((slug) => task(slug, { milestone: 1 })),
      );
      const [first] = await tasksOf(harness);
      await startRun(harness, first.key);
      const live = liveOf(harness);
      const change = (status: 'running' | 'waiting') =>
        heard(harness, () =>
          harness.runs.change(first.key, (run) => writeRunState(run, { status })).then(() => undefined),
        );
      await live.parts(await change('running'));
      return { live, next: () => change('waiting') };
    }

    /** What `live` sends for the batch, counted under an operation of its own as the server counts it. */
    const counted = (live: BacklogLive, batch: Awaited<ReturnType<typeof heard>>) =>
      reportOf({ kind: 'live', name: 'live backlog' }, () => live.parts(batch));

    it.each([2, 40])('reads a status change of a task of a milestone of %i tasks in at most 6 statements', (count) =>
      withActions(async (harness) => {
        const { live, next } = await warmed(harness, count);

        const { result, report } = await counted(live, await next());

        expect(result[0].items?.tasks.changed.map((row) => row.slug)).toEqual(['t0']);
        expect(report.statements.length).toBeLessThanOrEqual(6);
        expect(judge(report)).toEqual([]);
      }),
    );

    it('sends the same number of statements for 2 tasks as for 40', async () => {
      const sent: number[] = [];
      for (const count of [2, 40]) {
        await withActions(async (harness) => {
          const { live, next } = await warmed(harness, count);
          sent.push((await counted(live, await next())).report.statements.length);
        });
      }

      expect(sent[1]).toBe(sent[0]);
    });

    it('reads no instructions of a run a second status change names again, and reads them after a new one', () =>
      withActions(async (harness) => {
        const { live, next } = await warmed(harness, 2);
        const [one] = await tasksOf(harness);
        const instructions = ({ report }: { report: OperationReport }) =>
          report.statements.filter((statement) => /FROM "documents"/.test(statement.text));

        const second = await counted(live, await next());
        const run = (await harness.runs.findRun(one.key))!;
        const stored = await heard(harness, () =>
          harness.documents.putDocument(run, 'instructions:implement', 'Also add tests', 'ada'),
        );
        const third = await counted(live, stored);

        expect(instructions(second)).toEqual([]);
        expect(instructions(third)).toHaveLength(1);
        expect(third.result[0].items?.briefs[one.key].instructions).toMatchObject([{ text: 'Also add tests' }]);
      }));
  });

  it('sends one event for a batch of a status change, a decision and an instruction, equal to what a fresh read gives', () =>
    withActions(async (harness) => {
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'One', goal: '' });
      await harness.actions.proposeMilestone('ada', 'shop', { title: 'Two', goal: '' });
      await harness.actions.addTasks('ada', 'shop', [
        task('base', { milestone: 1 }),
        task('after', { milestone: 2, depends: ['base'] }),
      ]);
      const [base] = await tasksOf(harness);
      await startRun(harness, base.key);
      const run = (await harness.runs.findRun(base.key))!;

      const batch = await heard(harness, async () => {
        await harness.runs.change(base.key, (row) => writeRunState(row, { status: 'running' }));
        await harness.actions.recordDecision('ada', 'shop', { text: 'Use SQLite' });
        await harness.documents.putDocument(run, 'instructions:implement', 'Also add tests', 'ada');
      });
      const [event] = await liveOf(harness).parts(batch);

      const view = await harness.queries.view('shop', 'all');
      const decisions = await harness.queries.decisions('shop');
      expect(event.items?.tasks.changed.map((row) => row.slug)).toEqual(['base', 'after']);
      expect(event.items?.tasks.changed).toEqual(view.tasks);
      expect(event.items?.milestones.changed).toEqual(view.milestones.filter((item) => item.number === 1));
      expect(event.items?.briefs[base.key].instructions).toMatchObject([{ text: 'Also add tests' }]);
      expect(event.items?.decisions).toEqual(decisions);
      expect(event.items?.lastDecisionId).toBe(view.lastDecisionId);
      expect(event.summaries).toEqual(await harness.queries.summaryChange('shop'));
    }));
});
