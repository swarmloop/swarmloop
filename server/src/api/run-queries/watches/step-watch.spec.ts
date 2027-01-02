import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { LatestRow } from '../../../history/step-status';
import type { StepView } from '../../../contract/api';
import type { Clock } from '../../../core/clock';
import type { CheckCommandEntity, DocumentEntity, RunEntity, StepStatEntity } from '../../../history/entities';
import type { LiveChange, StepEventChange } from '../../../live/change';
import { LiveWatches } from '../../../live/watch-registry';
import type { ReviewResult } from '../../../agent-result/definitions/review';
import { ARTIFACTS, reviewResultOf } from '../../../steps/contract/artifacts';
import type { StepDetailSources } from '../step-detail';
import { recordedDocuments, storedDocument } from './part-watch.spec-helpers';
import { stepWatch } from './step-watch';

const QUERY = { key: 'proj-1', step: 'implement' };

const stat = (id: number, over: Partial<StepStatEntity> = {}): StepStatEntity =>
  ({
    id,
    runId: 7,
    step: 'implement',
    attempt: id - 10,
    attemptId: `attempt-${id}`,
    status: 'done',
    model: 'model',
    mode: 'agent',
    effort: null,
    effortNote: null,
    durationMs: 10,
    preparedMs: null,
    tokensIn: 0,
    tokensOut: 0,
    usd: 0,
    cpuAvg: 0,
    cpuPeak: 0,
    memAvg: 0,
    memPeak: 0,
    killReason: null,
    finishedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }) as StepStatEntity;

const document = (id: number, kind: string, stepStatId: number, body = `body ${id}`): DocumentEntity => ({
  ...storedDocument(id, kind, body),
  stepStatId,
  attempt: 1,
});

const command = (id: number, attemptId: string, status: string): CheckCommandEntity =>
  ({
    id,
    runId: 7,
    attemptId,
    commandIndex: id,
    repo: 'app',
    command: 'lint',
    name: null,
    status,
  }) as CheckCommandEntity;

function setup(over: { step?: string; running?: boolean } = {}) {
  const step = over.step ?? 'implement';
  const asked: string[] = [];
  const db = {
    run: {
      id: 7,
      key: 'proj-1',
      status: over.running ? 'running' : 'idle',
      currentStep: step,
      activeAttempt: over.running ? 'attempt-live' : null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as RunEntity,
    stats: [stat(11, { step }), stat(12, { step })],
    documents: [document(1, 'implementation', 11, 'one'), document(2, 'implementation', 12, 'two')],
    commands: [] as CheckCommandEntity[],
    cursor: 5,
    open: null as string | null,
  };
  const stored = db.documents;
  const sources = {
    runs: {
      findRun: async () => {
        asked.push('run');
        return db.run;
      },
    },
    documents: {
      ...recordedDocuments(stored, asked),
      listDocuments: async () => {
        asked.push('every document');
        return stored;
      },
    },
    visits: {
      listStats: async () => {
        asked.push('stats');
        return [...db.stats];
      },
      statsByIds: async (_runId: number, ids: number[]) => {
        asked.push(`stats ${ids.join(',')}`);
        return db.stats.filter((one) => ids.includes(one.id));
      },
      exchangeLog: async (ids: number[]) => {
        asked.push(`exchanges ${ids.join(',')}`);
        return { rows: [], withText: new Set<number>() };
      },
      listSamples: async (ids: number[]) => {
        asked.push(`samples ${ids.join(',')}`);
        return [];
      },
    },
    checkCommands: {
      list: async () => {
        asked.push('commands');
        return [...db.commands];
      },
      listOfAttempt: async (_runId: number, attemptId: string) => {
        asked.push(`commands of ${attemptId}`);
        return db.commands.filter((one) => one.attemptId === attemptId);
      },
    },
    runReport: {
      renderForPage: async () => {
        asked.push('report');
        return null;
      },
    },
    reviewers: {
      visitsOf: async () => {
        asked.push('visits of the reviewer');
        return [];
      },
    },
    visitDeps: {
      events: {
        launchState: async () => {
          asked.push('running visit');
          return 'none';
        },
        openCommand: async () => db.open,
        slowestBefore: async () => [],
        startedAt: async () => null,
      },
      clock: { now: () => Date.parse('2026-01-01T00:01:00.000Z') } as Clock,
      pipeline: { claimed: () => false },
      calls: {
        rowsOfAttempt: async () => {
          asked.push('attempt rows');
          return [];
        },
      },
      visits: {
        lastStat: async () => {
          asked.push('last visit row');
          return db.stats.at(-1) ?? null;
        },
      },
    },
    statuses: {
      latest: async () => {
        asked.push('statuses');
        return new Map<string, LatestRow>([[step, { status: 'running', open: true }]]);
      },
    },
    config: new AppConfig(testEnv()),
    clock: { now: () => Date.parse('2026-01-01T00:01:00.000Z') } as Clock,
    meta: async (_run: RunEntity, name: string) => {
      asked.push('meta');
      return { descriptor: { name, kind: 'agent' }, eventsCursor: db.cursor, filesRemoved: false };
    },
  } as unknown as StepDetailSources;
  const watches = new LiveWatches();
  watches.define(
    'step',
    stepWatch(() => sources),
  );
  const sent: Array<{ part: unknown }> = [];
  watches.connect({ id: 's', login: null, emit: (_event, payload) => void sent.push(payload as { part: unknown }) });
  const query = { ...QUERY, step };
  return { watches, sent, asked, db, query };
}

const visit = (step: string, id?: number): LiveChange => ({ kind: 'visit', key: QUERY.key, step, id });
const documentChange = (kind: string, id: number): LiveChange => ({
  kind: 'document',
  key: QUERY.key,
  document: kind,
  id,
});
const event = (step: string, seq: number): StepEventChange => ({ kind: 'event', key: QUERY.key, step, seq });
const changedKeys = (part: unknown): string[] => Object.keys((part as { changed: object }).changed).sort();
const visitsOf = (part: unknown) => (part as { changed: Pick<StepView, 'visits'> }).changed.visits;

describe('the step watch', () => {
  it('sends the whole step view first, and a socket that joins gets it with no read', async () => {
    const { watches, sent, asked, query } = setup();
    await watches.watch('s', 'step', query);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ ...QUERY, part: { view: { step: 'implement' } } });
    const view = (sent[0].part as { view: StepView }).view;
    expect(view.visits.map((one) => one.key)).toEqual(['visit-11', 'visit-12']);
    asked.length = 0;
    const joined: Array<{ part: unknown }> = [];
    watches.connect({ id: 'late', login: null, emit: (_event, payload) => void joined.push(payload as never) });
    await watches.watch('late', 'step', query);
    expect(asked).toEqual([]);
    expect(joined[0].part).toEqual({ view });
  });

  describe('after the first answer', () => {
    it('reads only the visit a visit change names, with its exchanges and samples, and sends only the visits', async () => {
      const { watches, sent, asked, db, query } = setup();
      await watches.watch('s', 'step', query);
      asked.length = 0;
      db.stats[1] = stat(12, { usd: 3 });
      await watches.onBatch([visit('implement', 12)], []);
      expect(asked).toEqual(['stats 12', 'exchanges 12', 'samples 12']);
      expect(changedKeys(sent[1].part)).toEqual(['visits']);
      expect(visitsOf(sent[1].part).map((one) => one.usd)).toEqual([0, 3]);
    });

    it('builds the new last visit and the one that was last again, which held the documents of no visit', async () => {
      const { watches, sent, db, query } = setup();
      db.documents.push(document(3, 'implementation', 0, 'of no visit'));
      await watches.watch('s', 'step', query);
      db.stats.push(stat(13));
      await watches.onBatch([visit('implement', 13)], []);
      const bodies = visitsOf(sent[1].part).map((one) => one.documents.map((item) => item.body));
      expect(bodies).toEqual([['one'], ['two'], ['of no visit']]);
    });

    it('reads only the document of a kind the step shows by its id, and sends only the visits', async () => {
      const { watches, sent, asked, db, query } = setup();
      await watches.watch('s', 'step', query);
      asked.length = 0;
      db.documents.push(document(3, 'implementation', 12, 'three'));
      await watches.onBatch([documentChange('implementation', 3)], []);
      expect(asked).toEqual(['ids 3']);
      expect(changedKeys(sent[1].part)).toEqual(['visits']);
      expect(visitsOf(sent[1].part)[1].documents.map((item) => item.body)).toEqual(['two', 'three']);
    });

    it('shows the interruption note a document rewrote on its visit', async () => {
      const { watches, sent, asked, db, query } = setup();
      await watches.watch('s', 'step', query);
      asked.length = 0;
      const note = { at: '2026-01-01T00:00:00.000Z', relaunched: false, cause: 'start' };
      db.documents.push(document(3, 'interruption', 12, JSON.stringify(note)));
      await watches.onBatch([documentChange('interruption', 3)], []);
      expect(asked).toEqual(['ids 3']);
      expect(visitsOf(sent[1].part)[1].interruption).toMatchObject({ relaunched: false });
    });

    it('reads nothing for a document of a kind the step does not show', async () => {
      const { watches, sent, asked, query } = setup();
      await watches.watch('s', 'step', query);
      asked.length = 0;
      await watches.onBatch([documentChange('spend', 9)], []);
      expect(asked).toEqual([]);
      expect(sent).toHaveLength(1);
    });

    it('reads the visit row by its id for a document that names a visit it does not hold', async () => {
      const { watches, sent, asked, db, query } = setup();
      await watches.watch('s', 'step', query);
      asked.length = 0;
      db.stats.push(stat(13));
      db.documents.push(document(3, 'implementation', 13, 'three'));
      await watches.onBatch([documentChange('implementation', 3)], []);
      expect(asked).toEqual(['ids 3', 'stats 13', 'exchanges 13', 'samples 13']);
      expect(visitsOf(sent[1].part).map((one) => one.key)).toEqual(['visit-11', 'visit-12', 'visit-13']);
    });

    it('reads only the commands of the round a check change names, and sends only the commands', async () => {
      const { watches, sent, asked, db, query } = setup({ step: 'checks' });
      db.commands.push(command(1, 'round-1', 'passed'));
      await watches.watch('s', 'step', query);
      asked.length = 0;
      db.commands.push(command(2, 'round-2', 'running'));
      await watches.onBatch([{ kind: 'check', key: QUERY.key, step: 'checks', round: 'round-2' }], []);
      expect(asked).toEqual(['commands of round-2']);
      expect(changedKeys(sent[1].part)).toEqual(['commands']);
      expect((sent[1].part as { changed: { commands: unknown[] } }).changed.commands).toHaveLength(2);
    });

    it('reads the commands of the run for a check change that names no round', async () => {
      const { watches, asked, db, query } = setup({ step: 'checks' });
      await watches.watch('s', 'step', query);
      asked.length = 0;
      db.commands.push(command(1, 'round-1', 'passed'));
      await watches.onBatch([{ kind: 'check', key: QUERY.key, step: 'checks' }], []);
      expect(asked).toEqual(['commands']);
    });

    it('reads no visit row for a command or an attempt event, and sends the events cursor and the running visit', async () => {
      const { watches, sent, asked, db, query } = setup({ running: true });
      await watches.watch('s', 'step', query);
      asked.length = 0;
      db.open = 'npm test';
      await watches.refresh('step', undefined, [event('implement', 9)]);
      expect(asked).toEqual(['last visit row', 'attempt rows', 'running visit']);
      expect(changedKeys(sent[1].part)).toEqual(['eventsCursor', 'visits']);
      expect((sent[1].part as { changed: { eventsCursor: number } }).changed.eventsCursor).toBe(9);
      expect(visitsOf(sent[1].part).at(-1)).toMatchObject({ id: -1, now: 'npm test' });
    });

    it('reads only the run row, what the step says of itself and the running visit for a write of the run', async () => {
      const { watches, sent, asked, db, query } = setup({ running: true });
      await watches.watch('s', 'step', query);
      asked.length = 0;
      db.cursor = 8;
      await watches.onBatch([{ kind: 'run', key: QUERY.key, columns: ['title'] }], []);
      expect(asked).toEqual(['run', 'statuses', 'meta', 'last visit row', 'attempt rows', 'running visit']);
      expect(changedKeys(sent[1].part)).toEqual(['eventsCursor']);
    });

    it.each<[string, LiveChange]>([
      ['a visit of another step', visit('plan', 9)],
      ['a visit of another run', { kind: 'visit', key: 'proj-2', step: 'implement', id: 9 }],
      ['a spend of the run', { kind: 'run', key: QUERY.key, columns: ['spentUsd'] }],
      ['an agent change', { kind: 'agent', key: QUERY.key, step: 'implement' }],
      ['a document of another run', { kind: 'document', key: 'proj-2', document: 'implementation', id: 9 }],
    ])('reads nothing and sends nothing after %s', async (_name, change) => {
      const { watches, sent, asked, query } = setup();
      await watches.watch('s', 'step', query);
      asked.length = 0;
      await watches.onBatch([change], []);
      expect(asked).toEqual([]);
      expect(sent).toHaveLength(1);
    });

    it('sends nothing when what a change named did not change the view', async () => {
      const { watches, sent, query } = setup();
      await watches.watch('s', 'step', query);
      await watches.onBatch([visit('implement', 12)], []);
      expect(sent).toHaveLength(1);
    });
  });

  it('reads the report of the code review again after a visit of it', async () => {
    const { watches, asked, db, query } = setup({ step: 'code-review' });
    await watches.watch('s', 'step', query);
    asked.length = 0;
    db.stats.push(stat(13, { step: 'code-review' }));
    await watches.onBatch([visit('code-review', 13)], []);
    expect(asked).toEqual(['stats 13', 'exchanges 13', 'samples 13', 'report']);
  });

  describe('for a reviewer of the code review', () => {
    it('builds the visits again from the rows it keeps after a document of the reviewer, and after a write of the run', async () => {
      const { watches, asked, db, query } = setup({ step: 'code-review-code' });
      db.documents.push(document(3, 'review_code', 11, 'notes'));
      await watches.watch('s', 'step', query);
      asked.length = 0;
      await watches.onBatch([documentChange('review_code', 3)], []);
      expect(asked).toEqual(['ids 3', 'visits of the reviewer']);
      asked.length = 0;
      await watches.onBatch([{ kind: 'run', key: QUERY.key, columns: ['title'] }], []);
      expect(asked).toEqual(['run', 'statuses', 'meta', 'visits of the reviewer']);
    });

    it('reads nothing for a document of a kind the reviewer does not show', async () => {
      const { watches, asked, query } = setup({ step: 'code-review-code' });
      await watches.watch('s', 'step', query);
      asked.length = 0;
      await watches.onBatch([documentChange('implementation', 4)], []);
      expect(asked).toEqual([]);
    });
  });

  describe('for the code review, after a return of a visit that stored a ruled-out review as ok', () => {
    const PASSED: ReviewResult = {
      decision: 'ok',
      review: 'Fine.',
      summary: ['ok'],
      reason: 'The planner ruled the finding out.',
    };
    const reviewDocument = (id: number, stepStatId: number): DocumentEntity => {
      const stored = reviewResultOf('requirements');
      return document(id, stored.kind, stepStatId, stored.format(PASSED));
    };
    const returnDocument = (id: number, stepStatId: number): DocumentEntity =>
      document(id, ARTIFACTS.return.kind, stepStatId, '## requirements\nThe finding holds.\n');
    it('shows the visit as returned on the first read, not as done', async () => {
      const { watches, sent, db, query } = setup({ step: 'code-review' });
      // The visit that sent work back is stored returned (the writer's word), with its return document.
      db.stats[1] = { ...db.stats[1], status: 'returned' };
      db.documents.push(reviewDocument(3, 12), returnDocument(4, 12));
      await watches.watch('s', 'step', query);
      const view = (sent[0].part as { view: StepView }).view;
      expect(view.visits[1]).toMatchObject({ status: 'returned', decision: 'decision: return' });
    });

    it('shows the visit as returned when the visit that sent the work back ends after the first read', async () => {
      const { watches, sent, asked, db, query } = setup({ step: 'code-review' });
      db.documents.push(reviewDocument(3, 12));
      await watches.watch('s', 'step', query);
      expect((sent[0].part as { view: StepView }).view.visits[1]).toMatchObject({ status: 'done' });
      asked.length = 0;
      db.documents.push(returnDocument(4, 12));
      db.stats[1] = { ...db.stats[1], status: 'returned' };
      await watches.onBatch([visit('code-review', 12), documentChange(ARTIFACTS.return.kind, 4)], []);
      expect(asked).toEqual(['stats 12', 'exchanges 12', 'samples 12', 'ids 4', 'report']);
      expect(visitsOf(sent[1].part)[1]).toMatchObject({ status: 'returned', decision: 'decision: return' });
    });
  });
});
