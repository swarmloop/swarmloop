import { backgroundWork } from '../core/runtime/background-work';
import { flushPromises, gate } from '../core/runtime/background-work.spec-helpers';
import type { FigureRun, FinalFigures } from '../history/figures/final-figures';
import type { FinalFiguresStore } from '../history/figures/final-figures.store';
import type { EtaHistoryRepository, FinishedRun } from '../history/stats/eta-history.repository';
import { EtaSummary } from './eta-summary';

const MIN = 60_000;
const START = Date.parse('2026-01-01T00:00:00.000Z');

function plainRun(id: number, implementMinutes: number): FinishedRun {
  const created = START + id * 60 * MIN;
  const entered = new Date(created).toISOString();
  return {
    id,
    kind: 'plain',
    createdAt: entered,
    mergedAt: null,
    steps: [
      {
        step: 'implement',
        enteredAt: entered,
        lastFinishedAt: new Date(created + implementMinutes * MIN).toISOString(),
      },
    ],
    waits: [],
  };
}

/** The run row and the figures the store tells its listeners about a done run that took `implementMinutes`. */
function heardRun(id: number, implementMinutes: number, mergeOutcome: string | null = null) {
  const run = plainRun(id, implementMinutes);
  const row = {
    id,
    key: `run-${id}`,
    status: 'done',
    createdAt: run.createdAt,
    updatedAt: run.createdAt,
    doneAt: run.createdAt,
    parentRunId: null,
    epicAt: null,
    backlogId: null,
    mergeOk: false,
    mergeOutcome,
    finalFigures: null,
    spentUsd: 0,
    activeMs: 0,
    returns: 0,
  } satisfies FigureRun;
  const figures = { steps: run.steps, waits: [] } as unknown as FinalFigures;
  return { row, figures };
}

function setup(history: FinishedRun[] = [plainRun(1, 10)]) {
  let reads = 0;
  let answer = history;
  const listeners: ((run: FigureRun, figures: FinalFigures | null) => void)[] = [];
  const repository = {
    finishedRuns: async () => {
      reads += 1;
      return answer;
    },
  } as unknown as EtaHistoryRepository;
  const figures = {
    onRunSeen: (listener: (run: FigureRun, made: FinalFigures | null) => void) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
  } as unknown as FinalFiguresStore;
  const summary = new EtaSummary(repository, figures);
  return {
    summary,
    reads: () => reads,
    setHistory: (runs: FinishedRun[]) => (answer = runs),
    hear: (id: number, minutes: number, outcome: string | null = null) => {
      const { row, figures: made } = heardRun(id, minutes, outcome);
      listeners.forEach((listener) => listener(row, made));
    },
    /** The store tells of a run that left done: its row is not done and it has no figures. */
    hearNotDone: (id: number, minutes: number) => {
      const { row } = heardRun(id, minutes);
      listeners.forEach((listener) => listener({ ...row, status: 'running' }, null));
    },
  };
}

describe('EtaSummary', () => {
  it('reads the finished runs once, and does not follow the history after that', async () => {
    const { summary, setHistory, reads } = setup();
    expect((await summary.table()).plain.steps.implement).toEqual([10 * MIN]);

    setHistory([plainRun(1, 30)]);
    expect((await summary.table()).plain.steps.implement).toEqual([10 * MIN]);
    expect(reads()).toBe(1);
  });

  it('takes in a done run it hears of, and replaces it when it is heard of again', async () => {
    const { summary, hear } = setup([plainRun(1, 10)]);
    await summary.table();

    hear(2, 30);
    expect((await summary.table()).unstarted.task).toBe(20 * MIN);

    hear(2, 50);
    expect((await summary.table()).unstarted.task).toBe(30 * MIN);
  });

  it('takes a run out of the window when it no longer counts', async () => {
    const { summary, hear } = setup([plainRun(1, 10)]);
    await summary.table();
    hear(2, 50);
    expect((await summary.table()).unstarted.task).toBe(30 * MIN);

    hear(2, 50, JSON.stringify({ closed: { repo: 'app', by: null, at: '2026-01-02T00:00:00.000Z' } }));

    expect((await summary.table()).unstarted.task).toBe(10 * MIN);
  });

  it('learns from the newest runs of a kind: a newer run outweighs the older ones', async () => {
    const older = Array.from({ length: 60 }, (_, index) => plainRun(index + 1, 30));
    const { summary, hear } = setup(older);
    expect((await summary.table()).plain.steps.implement).toEqual(Array(50).fill(30 * MIN));

    for (let id = 61; id <= 100; id++) hear(id, 10);

    expect((await summary.table()).plain.steps.implement).toEqual([
      ...Array(40).fill(10 * MIN),
      ...Array(10).fill(30 * MIN),
    ]);
  });

  it('takes a run out of its window when it is heard of as not done, as a Replay sends it back', async () => {
    const { summary, hear, hearNotDone } = setup([plainRun(1, 10)]);
    await summary.table();
    hear(2, 50);
    expect((await summary.table()).unstarted.task).toBe(30 * MIN);

    hearNotDone(2, 50);

    expect((await summary.table()).unstarted.task).toBe(10 * MIN);
  });

  it('applies what it heard before its first read after that read', async () => {
    const { summary, hear, setHistory } = setup();
    hear(2, 30);
    setHistory([plainRun(1, 10)]);

    expect((await summary.table()).unstarted.task).toBe(20 * MIN);
  });

  it('tells a listener when a run enters or leaves a window after the first read, and not when nothing changed', async () => {
    const { summary, hear, hearNotDone } = setup([plainRun(1, 10)]);
    const calls: string[] = [];
    summary.onChanged(() => calls.push('changed'));
    hear(2, 30);
    expect(calls).toEqual([]);

    await summary.table();
    hear(3, 30);
    expect(calls).toEqual(['changed']);

    hear(3, 30);
    hearNotDone(9, 10);
    expect(calls).toEqual(['changed']);

    hearNotDone(3, 30);
    expect(calls).toEqual(['changed', 'changed']);
  });

  it('stops telling a listener that has stopped', async () => {
    const { summary, hear } = setup();
    await summary.table();
    const calls: string[] = [];
    const stop = summary.onChanged(() => calls.push('changed'));
    stop();
    hear(2, 30);
    expect(calls).toEqual([]);
  });

  it('stops listening on destroy', async () => {
    const { summary, hear } = setup();
    await summary.table();
    summary.onModuleDestroy();
    hear(2, 30);
    expect((await summary.table()).unstarted.task).toBe(10 * MIN);
  });

  it('its close waits for a table that RunEtaKeeper asks for after the close began', async () => {
    const { summary } = setup();
    const keeper = backgroundWork.owner('RunEtaKeeper');
    const asked = gate();
    const answer = keeper.track(asked.passed.then(() => summary.table()));
    let closed = false;
    const closing = summary.onModuleDestroy().then(() => {
      closed = true;
    });
    try {
      await flushPromises();
      expect(closed).toBe(false);
    } finally {
      asked.open();
    }
    await closing;
    expect((await answer).unstarted.task).toBe(10 * MIN);
  });

  it('refuses a table asked for after its close has returned', async () => {
    const { summary } = setup();
    await summary.onModuleDestroy();
    await expect(summary.table()).rejects.toThrow('EtaSummary is closed');
  });
});
