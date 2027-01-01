import { DataSource } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { meterDatabase, type DatabaseMeter } from '../../api/database-meter.spec-helpers';
import { REASON } from '../../contract/states/run-state';
import { TAKES_LONGER, WAITS_FOR_YOU, type RunEta } from '../../contract/views/eta';
import { etaAfter } from '../../eta/run-eta';
import { RunEtaStore } from '../../history/kept-figures/run-eta.store';
import { writeRunState, type RunStateChange } from '../../history/run-state';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import type { CallStart } from '../../history/agent-calls/agent-call';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import type { PlaceHolder } from '../../history/runs/run-state-sql';
import { PlaceKeeper } from '../places/place-keeper';
import { noFigures, type TaskFigures } from './task-figures';
import { taskFiguresOn } from './queries.spec-helpers';

const SECOND = 1000;
/** A run is done once its merge requests have an outcome. */
const DONE: RunStateChange = {
  status: 'done',
  merge: { closed: { repo: 'web', by: null, at: '2026-01-01T00:00:00.000Z' } },
};

const MERGED: RunStateChange['merge'] = {
  merged: { web: { sha: 'abc', by: null, at: '2026-01-01T00:00:00.000Z', url: null } },
};

async function withFigures(
  test: (parts: {
    figures: TaskFigures;
    runs: RunRepository;
    spend: (runKey: string | undefined, usd: number, turnKey?: string) => Promise<void>;
    advance: (ms: number) => void;
    put: (key: string, kind: string, body: string) => Promise<void>;
    /** Stores the estimate of a run: a time left from now, or one with no time. */
    keep: (key: string, eta: number | RunEta) => Promise<void>;
    meter: DatabaseMeter;
    places: PlaceKeeper;
  }) => Promise<void>,
  env: Parameters<typeof repositoryDatabase>[0] = {},
): Promise<void> {
  const db = await repositoryDatabase(env);
  try {
    const runs = db.app.get(RunRepository);
    const calls = db.app.get(AgentCallRepository);
    const documents = db.app.get(DocumentRepository);
    const places = new PlaceKeeper(runs, db.app.get(AppConfig));
    const figures = taskFiguresOn(db.app, db.clock, places);
    let chats = 0;
    await test({
      figures,
      runs,
      advance: (ms) => db.clock.advance(ms),
      meter: meterDatabase(db.app.get(DataSource)),
      places,
      spend: async (runKey, usd, turnKey) => {
        const start: CallStart = {
          kind: 'call',
          startedAt: db.clock.iso(),
          resumed: false,
          runtime: 'claude',
          model: 'claude-opus-5-5',
          requestText: 'do it',
          chatId: `chat-${(chats += 1)}`,
          ...(runKey ? { runKey, step: 'implement' } : { turnKey }),
        };
        const id = await calls.open(start);
        await calls.addRequest(id, {
          model: 'claude-opus-5-5',
          input: 1,
          cacheRead: 0,
          cacheWrite: 0,
          output: 1,
          usd,
          price: { input: 5, output: 25 },
        });
      },
      put: async (key, kind, body) => {
        await documents.putDocument((await runs.findRun(key))!, kind, body);
      },
      keep: async (key, eta) => {
        const stored = typeof eta === 'number' ? etaAfter(eta, db.clock.iso()) : eta;
        await db.app.get(RunEtaStore).keep((await runs.findRun(key))!, stored);
      },
    });
  } finally {
    await db.close();
  }
}

async function open(runs: RunRepository, key: string, change: RunStateChange = { status: 'running' }, epic = false) {
  const run = await runs.insertRun(runs.newWaitingRun(key, null, 'ada'));
  return runs.change(run.key, (row) => {
    row.epicAt = epic ? '2026-01-01T00:00:00.000Z' : null;
    writeRunState(row, change);
    row.currentStep = 'implement';
  });
}

async function openChild(runs: RunRepository, parentId: number, key: string, title: string, change: RunStateChange) {
  const child = await runs.openSubtask(key, parentId, key);
  await runs.change(child.key, (row) => {
    row.title = title;
    row.currentStep = 'checks';
    writeRunState(row, change);
  });
}

describe('TaskFigures', () => {
  it('lists the subtasks of a split task and counts their spend in its cost', () =>
    withFigures(async ({ figures, runs, spend, advance }) => {
      const parent = await open(runs, 'epic-1', { status: 'running' }, true);
      await openChild(runs, parent.id, 'sub-a', 'First part', { status: 'running' });
      await openChild(runs, parent.id, 'sub-b', 'Second part', { status: 'running' });
      await spend('sub-a', 2);
      await runs.change('sub-a', (row) => writeRunState(row, DONE));
      await spend('epic-1', 1);
      await spend('sub-b', 0.5);
      advance(90 * SECOND);

      const found = (await figures.of(new Map([['epic-1', (await runs.findRun('epic-1'))!]]))).byRun.get('epic-1');

      expect(found?.usd).toBe(3.5);
      expect(found?.subtaskCounts).toEqual({ merged: 0, running: 1, waiting: 1, total: 2 });
    }));

  it('lists the subtask lines of one epic with their title, state, status, step, cost and time', () =>
    withFigures(async ({ figures, runs, spend, advance }) => {
      const parent = await open(runs, 'epic-1', { status: 'running' }, true);
      await openChild(runs, parent.id, 'sub-a', 'First part', { status: 'running' });
      await openChild(runs, parent.id, 'sub-b', 'Second part', { status: 'running' });
      await spend('sub-a', 2);
      await runs.change('sub-a', (row) => writeRunState(row, DONE));
      await spend('sub-b', 0.5);
      advance(90 * SECOND);

      expect(await figures.linesOf(parent)).toEqual([
        {
          title: 'First part',
          state: 'done',
          status: 'blocked',
          step: 'checks',
          runKey: 'sub-a',
          usd: 2,
          elapsedMs: 90 * SECOND,
        },
        {
          title: 'Second part',
          state: 'working',
          status: 'running',
          step: 'checks',
          runKey: 'sub-b',
          usd: 0.5,
          elapsedMs: 90 * SECOND,
        },
      ]);
    }));

  it('reads the subtask lines of every epic in one statement, and no call, step, loop row or subtask brief', () =>
    withFigures(async ({ figures, runs, spend, advance, meter }) => {
      const first = await open(runs, 'epic-1', { status: 'running' }, true);
      const second = await open(runs, 'epic-2', { status: 'running' }, true);
      await openChild(runs, first.id, 'sub-a', 'First part', { status: 'running' });
      await openChild(runs, second.id, 'sub-b', 'Second part', { status: 'running' });
      await spend('sub-a', 2);
      await spend('sub-b', 0.5);
      await spend('epic-2', 1);
      advance(90 * SECOND);
      const started = new Map([
        ['epic-1', (await runs.findRun('epic-1'))!],
        ['epic-2', (await runs.findRun('epic-2'))!],
      ]);

      const { result, sources: sent } = await meter.measure(() => figures.of(started));
      const found = result.byRun;

      expect(found.get('epic-1')).toMatchObject({ usd: 2, subtaskCounts: { running: 1 } });
      expect(found.get('epic-2')).toMatchObject({ usd: 1.5, subtaskCounts: { running: 1 } });
      expect(sent.filter((sql) => /"RunEntity"\."\w+" IN/.test(sql))).toHaveLength(1);
      expect(sent.filter((sql) => /agent_exchanges|step_stats|loop_events|"prompt"/.test(sql))).toEqual([]);
    }));

  it('gives a task that has not split no subtask counts, and leaves a planner turn out of its cost', () =>
    withFigures(async ({ figures, runs, spend }) => {
      await open(runs, 'plain-1');
      await spend('plain-1', 1.25);
      await spend(undefined, 9, 'turn-1');

      const found = (await figures.of(new Map([['plain-1', (await runs.findRun('plain-1'))!]]))).byRun.get('plain-1');

      expect(found?.subtaskCounts).toBeNull();
      expect(found?.usd).toBe(1.25);
    }));

  it('counts a running task from its start to now, and a done one from its start to its end', () =>
    withFigures(async ({ figures, runs, advance, keep }) => {
      await open(runs, 'going-1');
      await open(runs, 'ended-1');
      await keep('going-1', 600 * SECOND);
      advance(60 * SECOND);
      const ended = await runs.change('ended-1', (row) => {
        writeRunState(row, DONE);
        row.doneAt = new Date(Date.parse(row.createdAt) + 30 * SECOND).toISOString();
      });
      advance(60 * SECOND);

      const found = (
        await figures.of(
          new Map([
            ['going-1', (await runs.findRun('going-1'))!],
            ['ended-1', ended],
          ]),
        )
      ).byRun;

      expect(found.get('going-1')).toMatchObject({ elapsedMs: 120 * SECOND, step: 'implement' });
      expect(found.get('going-1')?.etaMs).toBe(480 * SECOND);
      expect(found.get('ended-1')).toMatchObject({ elapsedMs: 30 * SECOND, etaMs: null });
    }));

  it('lists the merge requests of the run', () =>
    withFigures(async ({ figures, runs, put }) => {
      await open(runs, 'merged-1');
      await put(
        'merged-1',
        'merge_request',
        'project: acme/web\niid: 7\nurl: https://host.example/acme/web/7\ndraft: false\n',
      );

      const found = (await figures.of(new Map([['merged-1', (await runs.findRun('merged-1'))!]]))).byRun.get(
        'merged-1',
      );

      expect(found?.mergeRequests).toEqual(['https://host.example/acme/web/7']);
    }));

  it('reads merge-request documents only for open runs missing from the merge requests it is given', () =>
    withFigures(async ({ figures, runs, put, meter }) => {
      await open(runs, 'held-1');
      await open(runs, 'fresh-1');
      await put('held-1', 'merge_request', 'project: web\niid: 1\nurl: https://host.example/web/1\ndraft: false\n');
      await put('fresh-1', 'merge_request', 'project: web\niid: 2\nurl: https://host.example/web/2\ndraft: false\n');
      const started = new Map([
        ['held-1', (await runs.findRun('held-1'))!],
        ['fresh-1', (await runs.findRun('fresh-1'))!],
      ]);
      const documentReads = (sources: string[]) => sources.filter((sql) => /document/i.test(sql));

      const all = await meter.measure(() => figures.of(started, new Map([['held-1', ['https://kept.example/1']]])));
      const none = await meter.measure(() =>
        figures.of(
          started,
          new Map([
            ['held-1', ['https://kept.example/1']],
            ['fresh-1', []],
          ]),
        ),
      );

      expect(all.result.byRun.get('held-1')?.mergeRequests).toEqual(['https://kept.example/1']);
      expect(all.result.byRun.get('fresh-1')?.mergeRequests).toEqual(['https://host.example/web/2']);
      expect(documentReads(all.sources).length).toBeGreaterThan(0);
      expect(none.result.byRun.get('fresh-1')?.mergeRequests).toEqual([]);
      expect(documentReads(none.sources)).toEqual([]);
    }));

  it('keeps the stored merge requests of a done task over the ones it is given', () =>
    withFigures(async ({ figures, runs, put }) => {
      await open(runs, 'ended-2');
      await put('ended-2', 'merge_request', 'project: web\niid: 1\nurl: https://host.example/web/1\ndraft: false\n');
      const done = await runs.change('ended-2', (row) => writeRunState(row, DONE));

      const found = await figures.of(new Map([['ended-2', done]]), new Map([['ended-2', ['https://stale.example/1']]]));

      expect(found.byRun.get('ended-2')?.mergeRequests).toEqual(['https://host.example/web/1']);
    }));

  it('takes a done task from its stored figures, and a task that is not done live', () =>
    withFigures(async ({ figures, runs, spend, put }) => {
      await open(runs, 'ended-1');
      await spend('ended-1', 2);
      await put('ended-1', 'merge_request', 'project: web\niid: 1\nurl: https://host.example/web/1\ndraft: false\n');
      await open(runs, 'going-1');
      await spend('going-1', 1);
      const done = await runs.change('ended-1', (row) => writeRunState(row, DONE));
      const seen = async () =>
        figures.of(
          new Map([
            ['ended-1', done],
            ['going-1', (await runs.findRun('going-1'))!],
          ]),
        );
      const first = (await seen()).byRun;
      await spend('ended-1', 5);
      await spend('going-1', 1);
      const later = (await seen()).byRun;

      expect(first.get('ended-1')).toMatchObject({ usd: 2, mergeRequests: ['https://host.example/web/1'] });
      expect(later.get('ended-1')).toEqual(first.get('ended-1'));
      expect(first.get('going-1')?.usd).toBe(1);
      expect(later.get('going-1')?.usd).toBe(2);
    }));

  it('gives the time left of the open tasks of a milestone from the stored estimates, and none when every task is merged', () =>
    withFigures(async ({ figures, runs, keep }) => {
      await open(runs, 'going-1');
      await keep('going-1', 30 * 60_000);
      const { milestoneEta } = await figures.of(new Map([['going-1', (await runs.findRun('going-1'))!]]));
      const task = { slug: 'going', status: 'running' as const, depends: [], runKey: 'going-1' };

      expect(milestoneEta([task])?.leftMs).toBe(30 * 60_000);
      expect(milestoneEta([{ ...task, status: 'merged' }])).toBeNull();
    }));

  it('says a milestone takes longer than usual when the run on its longest chain does, and waits for a person when one waits', () =>
    withFigures(async ({ figures, runs, keep }) => {
      await open(runs, 'going-1');
      await open(runs, 'waiting-1');
      const milestoneEta = async (...tasks: { slug: string; runKey: string }[]) =>
        (
          await figures.of(
            new Map([
              ['going-1', (await runs.findRun('going-1'))!],
              ['waiting-1', (await runs.findRun('waiting-1'))!],
            ]),
          )
        ).milestoneEta(tasks.map((task) => ({ ...task, status: 'running' as const, depends: [] })));
      const going = { slug: 'going', runKey: 'going-1' };
      const other = { slug: 'other', runKey: 'waiting-1' };

      await keep('going-1', TAKES_LONGER);
      expect(await milestoneEta(going)).toEqual(TAKES_LONGER);

      await keep('waiting-1', WAITS_FOR_YOU);
      expect(await milestoneEta(going, other)).toEqual(WAITS_FOR_YOU);
    }));

  it('gives the time left of a task from its stored estimate, none when it takes longer than usual', () =>
    withFigures(async ({ figures, runs, keep }) => {
      await open(runs, 'going-1');
      await open(runs, 'slow-1');
      await keep('going-1', 12 * 60_000);
      await keep('slow-1', TAKES_LONGER);
      const found = (
        await figures.of(
          new Map([
            ['going-1', (await runs.findRun('going-1'))!],
            ['slow-1', (await runs.findRun('slow-1'))!],
          ]),
        )
      ).byRun;

      expect(found.get('going-1')?.etaMs).toBe(12 * 60_000);
      expect(found.get('slow-1')?.etaMs).toBeNull();
    }));

  it('gives the time left of each active milestone by id, the same as the milestone estimate of the backlog view', () =>
    withFigures(async ({ figures, runs, keep }) => {
      await open(runs, 'going-1');
      await keep('going-1', 30 * 60_000);
      const run = (await runs.findRun('going-1'))!;
      const { milestoneEta } = await figures.of(new Map([['going-1', run]]));
      const task = { slug: 'going', status: 'running' as const, depends: [], runKey: 'going-1' };
      const summary = { milestoneId: 7, slug: 'going', status: 'running' as const, depends: [], run };
      const ended = { ...summary, milestoneId: 8, status: 'merged' as const, run: null };

      const left = await figures.timeLeftOf([{ id: 7 }, { id: 8 }], [summary, ended]);

      expect(left.get(7)).toEqual(milestoneEta([task]));
      expect(left.get(7)?.leftMs).toBe(30 * 60_000);
      expect(left.get(8)).toBeNull();
    }));

  it('a milestone takes the places its own runs do not hold: the limit less the places held outside it, at least 1', () =>
    withFigures(
      async ({ figures, runs, keep, places }) => {
        await open(runs, 'going-1');
        await open(runs, 'going-2');
        await keep('going-1', 30 * 60_000);
        await keep('going-2', 30 * 60_000);
        const found = new Map([
          ['going-1', (await runs.findRun('going-1'))!],
          ['going-2', (await runs.findRun('going-2'))!],
        ]);
        const tasks = [
          { slug: 'one', status: 'running' as const, depends: [], runKey: 'going-1' },
          { slug: 'two', status: 'running' as const, depends: [], runKey: 'going-2' },
        ];
        const summary = tasks.map(({ slug, status, depends }, index) => ({
          milestoneId: 7,
          slug,
          status,
          depends,
          run: [...found.values()][index],
        }));
        const [one, two] = [...found.values()];
        const own = [one, two].map(({ id }) => ({ id, parentRunId: null }));
        const partsOfOne = [901, 902].map((id) => ({ id, parentRunId: one.id }));
        const outside = { id: 999, parentRunId: null };
        /** Sets the runs that hold a place, as the place keeper reads them at its hand-out. */
        const holding = async (holders: PlaceHolder[]) => {
          jest.spyOn(runs, 'heldPlaces').mockResolvedValue(holders);
          await places.handOut(new Set(['holders']));
        };
        const left = async () => [
          (await figures.of(found)).milestoneEta(tasks)?.leftMs,
          (await figures.timeLeftOf([{ id: 7 }], summary)).get(7)?.leftMs,
        ];

        // Two task runs and their parts hold the two places; the milestone's own work leaves both usable.
        await holding([...own, ...partsOfOne]);
        expect(await left()).toEqual([30 * 60_000, 30 * 60_000]);
        // A run outside the milestone takes one of them.
        await holding([...own, ...partsOfOne, outside]);
        expect(await left()).toEqual([60 * 60_000, 60 * 60_000]);
        // Two outside runs take both: at least one place remains.
        await holding([...own, ...partsOfOne, outside, { id: 1000, parentRunId: null }]);
        expect(await left()).toEqual([60 * 60_000, 60 * 60_000]);
      },
      { RUNS_PARALLEL: 2 },
    ));

  it('shows a task whose run has not started as zeros', () => {
    expect(noFigures()).toEqual({
      step: null,
      usd: 0,
      elapsedMs: 0,
      etaMs: null,
      mergeRequests: [],
      mergedAt: null,
      subtaskCounts: null,
    });
  });

  it('gives a merged task the time its run merged, and an unmerged one none', () =>
    withFigures(async ({ figures, runs }) => {
      await open(runs, 'merged-1');
      await open(runs, 'going-1');
      await open(runs, 'closed-1');
      const merged = await runs.change('merged-1', (row) => {
        writeRunState(row, { status: 'done', merge: MERGED, doneAt: '2026-02-03T04:05:06.000Z' });
      });
      const closed = await runs.change('closed-1', (row) => writeRunState(row, DONE));

      const found = (
        await figures.of(
          new Map([
            ['merged-1', merged],
            ['going-1', (await runs.findRun('going-1'))!],
            ['closed-1', closed],
          ]),
        )
      ).byRun;

      expect(found.get('merged-1')?.mergedAt).toBe('2026-02-03T04:05:06.000Z');
      expect(found.get('going-1')?.mergedAt).toBeNull();
      expect(found.get('closed-1')?.mergedAt).toBeNull();
    }));

  it('counts the subtasks of an epic by state with skipped left out, and none for a task that has not split', () =>
    withFigures(async ({ figures, runs }) => {
      const parent = await open(runs, 'epic-1', { status: 'running' }, true);
      await openChild(runs, parent.id, 'sub-a', 'Merged part', { status: 'done', merge: MERGED });
      await openChild(runs, parent.id, 'sub-b', 'Running part', { status: 'running' });
      await openChild(runs, parent.id, 'sub-c', 'Green part', {
        status: 'waiting',
        reason: { code: REASON.readyToMerge, message: 'ready', on: 'merge' },
      });
      await openChild(runs, parent.id, 'sub-d', 'Checks wait part', { status: 'waiting' });
      await openChild(runs, parent.id, 'sub-e', 'Planned part', {
        status: 'waiting',
        currentStep: 'requirements',
        reason: { code: REASON.notStarted, message: 'not started', on: 'backlog' },
      });
      await openChild(runs, parent.id, 'sub-f', 'Closed part', DONE);
      await openChild(runs, parent.id, 'sub-g', 'Skipped part', {
        status: 'done',
        reason: { code: REASON.skipped, message: 'skipped' },
      });
      await open(runs, 'plain-1');

      const found = (
        await figures.of(
          new Map([
            ['epic-1', (await runs.findRun('epic-1'))!],
            ['plain-1', (await runs.findRun('plain-1'))!],
          ]),
        )
      ).byRun;

      expect(found.get('epic-1')?.subtaskCounts).toEqual({ merged: 1, running: 3, waiting: 2, total: 6 });
      expect(found.get('plain-1')?.subtaskCounts).toBeNull();
      expect((await figures.linesOf(parent)).map(({ runKey, status }) => [runKey, status])).toEqual([
        ['sub-a', 'merged'],
        ['sub-b', 'running'],
        ['sub-c', 'green'],
        ['sub-d', 'running'],
        ['sub-e', 'waiting'],
        ['sub-f', 'blocked'],
        ['sub-g', 'skipped'],
      ]);
    }));
});
