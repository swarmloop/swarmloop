import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { checkedSections } from '../../../testing/result-answer';
import type { RunEntity, StepStatEntity } from '../../../history/entities';
import type { LatestRow } from '../../../history/step-status';
import type { StepEventLog } from '../../../history/documents/step-event.log';
import { ReviewerSteps } from './reviewer-steps';

const NAME = 'code-review-code';

/** The agent texts a reviewer's attempts stored, held in memory: the only stored events a reviewer's visit reads. */
class StoredSaid {
  private readonly held = new Map<string, string[]>();

  store(step: string, attempt: string, stored: { said?: string[] }): this {
    this.held.set(`${step}/${attempt}`, stored.said ?? []);
    return this;
  }

  readonly events: Pick<StepEventLog, 'agentTextsOf'> = {
    agentTextsOf: async (_run, step, attempts) =>
      new Map(
        attempts.flatMap((attempt) => {
          const said = this.held.get(`${step}/${attempt}`) ?? [];
          return said.length > 0 ? [[attempt, said] as const] : [];
        }),
      ),
  };
}

/** The stored result of a reviewer's visit 7. */
const stored = (value: 'ok' | 'return') => ({
  stepStatId: 7,
  kind: 'review_code_result',
  body: JSON.stringify({ decision: value, review: 'notes', summary: ['notes'], ...checkedSections('code') }),
  attempt: 1,
  createdAt: '2026-01-01',
});

/** The reviewer step of a run in code review, whose stored events and call rows are `reads`; no file exists anywhere. */
function reviewerSteps(
  reads: StoredSaid,
  over: {
    running: boolean;
    stats?: StepStatEntity[];
    documents?: object[];
    rows?: Map<string, LatestRow>;
    calls?: { stepStatId: number; attemptId: string }[];
  },
) {
  const run = { id: 1, key: 'K-1', status: 'running', currentStep: 'code-review', activeAttempt: 'two' } as RunEntity;
  const steps = new ReviewerSteps({
    runs: { findRun: async () => run } as never,
    documents: { listDocuments: async () => over.documents ?? [] } as never,
    visits: {
      listStats: async () => over.stats ?? [],
      listSamples: async () => [],
      exchangeLog: async () => ({ rows: (over.calls ?? []) as never, withText: new Set() }),
    } as never,
    calls: { rowsOfAttempt: async () => [], rowsOfVisit: async () => [] },
    events: reads.events,
    statuses: { latest: async () => over.rows ?? new Map<string, LatestRow>() },
    config: new AppConfig(testEnv()),
    reviewRunning: () => over.running,
    runningVisit: async (_run, _name, previous) => ({ status: 'running', attempt: previous + 1 }) as never,
    meta: async () => ({}) as never,
  });
  return { steps, run };
}

function stepOf(
  reads: StoredSaid,
  over: {
    running: boolean;
    stats?: StepStatEntity[];
    documents?: object[];
    rows?: Map<string, LatestRow>;
    calls?: { stepStatId: number; attemptId: string }[];
  },
) {
  return reviewerSteps(reads, over).steps.step('K-1', NAME);
}

const only = (stored: { said?: string[] }) => new StoredSaid().store(NAME, 'two', stored);
/** The newest row of the reviewer: an open row that reads running is the reviewer's live visit. */
const runningRow = new Map<string, LatestRow>([[NAME, { status: 'running', open: true }]]);

describe('ReviewerSteps from stored events', () => {
  it('shows a running visit for a reviewer whose open row reads running, and has no end yet', async () => {
    const view = await stepOf(only({}), { running: true, rows: runningRow });
    expect(view.visits.map((visit) => visit.status)).toEqual(['running']);
  });

  it('shows no live visit for a reviewer whose row reads preparing, though its launch is stored', async () => {
    const rows = new Map<string, LatestRow>([[NAME, { status: 'preparing', open: true }]]);
    expect((await stepOf(only({}), { running: true, rows })).visits).toEqual([]);
  });

  const RUNTIMES: [string, string, string[]][] = [
    ['Claude Code', 'claude-opus-5-5', ['{"type":"result","subtype":"success","result":"decision: return"}']],
    ['Codex', 'gpt-5.5-codex', ['{"type":"item.completed","item":{"type":"agent_message","text":"decision: return"}}']],
    ['Cursor', 'composer-2', []],
  ];
  const OUTCOMES: ['ok' | 'return' | null, string, string | null][] = [
    ['ok', 'done', 'decision: ok'],
    ['return', 'returned', 'decision: return'],
    [null, 'failed', null],
  ];

  it.each(
    RUNTIMES.flatMap(([runtime, model, said]) =>
      OUTCOMES.map(([result, status, line]) => [runtime, model, said, result, status, line] as const),
    ),
  )(
    'shows the verdict of a reviewer that ended, from its stored review: %s (%s) %j then %s',
    async (_runtime, model, said, result, status, line) => {
      const word = result === 'return' ? 'returned' : result ? 'done' : 'failed';
      const stats = [{ id: 7, step: NAME, attempt: 1, model, status: word }] as StepStatEntity[];
      const reads = new StoredSaid().store(NAME, 'two', { said });
      const view = await stepOf(reads, { running: true, stats, documents: result ? [stored(result)] : [] });
      expect(view.visits).toMatchObject([{ status, decision: line }]);
    },
  );

  it('shows a reviewer whose launch ended and whose visit is not stored yet as running', async () => {
    const view = await stepOf(only({}), { running: true, rows: runningRow });
    expect(view.visits.map((visit) => visit.status)).toEqual(['running']);
  });

  it('shows no visit while nothing has launched', async () => {
    expect((await stepOf(only({}), { running: true })).visits).toEqual([]);
  });

  it('sizes the log of a finished visit from its stored messages', async () => {
    const stats = [{ id: 7, step: 'code-review', attemptId: 'one', status: 'done', attempt: 1 }] as StepStatEntity[];
    const documents = [{ stepStatId: 7, kind: 'review_code', body: 'notes', attempt: 1, createdAt: '2026-01-01' }];
    const reads = new StoredSaid().store(NAME, 'one', { said: ['abcde', 'fg'] });
    const view = await stepOf(reads, { running: false, stats, documents });
    expect(view.visits).toMatchObject([{ attemptId: 'one', logBytes: 8 }]);
  });

  it("sizes the log of a reviewer's own visit from its stored messages, not from a file", async () => {
    const stats = [{ id: 8, step: NAME, attemptId: 'one', status: 'done', attempt: 1 }] as StepStatEntity[];
    const reads = new StoredSaid().store(NAME, 'one', { said: ['abc', 'de'] });
    const view = await stepOf(reads, { running: false, stats });
    expect(view.visits).toMatchObject([{ attemptId: 'one', logBytes: 6 }]);
  });

  it("keeps the attempt of a reviewer's stored visit while a later round runs", async () => {
    const stats = [{ id: 8, step: NAME, attemptId: null, status: 'waiting', attempt: 1 }] as StepStatEntity[];
    const view = await stepOf(new StoredSaid(), { running: true, stats, calls: [{ stepStatId: 8, attemptId: 'one' }] });
    expect(view.visits).toMatchObject([{ attemptId: 'one' }]);
  });

  it('builds the same visits from the rows it is given as the step reads', async () => {
    const stats = [{ id: 7, step: 'code-review', attemptId: 'one', status: 'done', attempt: 1 }] as StepStatEntity[];
    const documents = [{ stepStatId: 7, kind: 'review_code', body: 'notes', attempt: 1, createdAt: '2026-01-01' }];
    const reads = new StoredSaid().store(NAME, 'one', { said: ['abcde', 'fg'] });
    const { steps, run } = reviewerSteps(reads, { running: false, stats, documents });
    const read = await steps.step('K-1', NAME);
    expect(read.visits).toHaveLength(1);
    expect(await steps.visitsOf(run, NAME, documents as never, stats, undefined)).toEqual(read.visits);
  });
});
