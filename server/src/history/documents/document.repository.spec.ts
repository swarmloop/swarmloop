import type { LiveChange } from '../../live/change';
import { LiveHub } from '../../live/live.hub';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { DataSource } from 'typeorm';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { DocumentEntity } from '../entities';
import { seedBacklogTask } from '../../steps/shared/questions/question-holds.spec-helpers';
import { storedState } from '../run-state';
import { DocumentRepository } from './document.repository';
import { repositoryDatabase } from '../repository.spec-helpers';
import { queryPlan } from '../database/query-plan.spec-helpers';
import { RunRepository } from '../runs/run.repository';

/** The statements that read the documents table: other work of the database in the meantime is not the read under test. */
function documentReads(sources: string[]): string[] {
  return sources.filter((sql) => sql.includes('"documents"'));
}

describe('DocumentRepository', () => {
  it('creates, reads and replaces the latest document without duplicate bodies', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
      expect(await documents.latestDocument('missing', 'requirements')).toBeNull();
      await documents.putDocument(run, 'requirements', 'first');
      expect(await documents.latestBody(run.key, 'requirements')).toBe('first');
      await documents.putDocument(run, 'requirements', 'first');
      expect(await documents.listDocuments(run.id)).toHaveLength(1);
      await documents.putDocument(run, 'requirements', 'updated');
      const rows = await documents.listDocuments(run.id);
      expect(rows.map((row) => row.body)).toEqual(['first', 'updated']);
      expect(await documents.latestDocument(run.key, 'requirements')).toEqual({
        id: rows[1].id,
        body: 'updated',
        createdAt: rows[1].createdAt,
      });
      expect(await documents.bodyBefore(run.key, 'requirements', rows[1].id)).toBe('first');
      expect(await documents.bodyBefore(run.key, 'requirements', rows[0].id)).toBeNull();
      await documents.putDocument(run, 'git_refusal', 'a\n1');
      await documents.putDocument(run, 'git_refusal', 'b\n2');
      expect(await documents.bodiesOfKind(run.id, 'git_refusal')).toEqual(['a\n1', 'b\n2']);
      expect(await documents.bodyBefore('missing', 'requirements', rows[1].id)).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('tells the live hub the kind and the row id of the document it stored, and nothing for a body it already holds', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const heard: LiveChange[] = [];
      db.app.get(LiveHub).onChanged((change) => heard.push(change));
      await documents.putDocument(run, 'requirements', 'first');
      await documents.putDocument(run, 'requirements', 'first');
      await documents.putDocument(run, 'instructions:plan', 'use tabs', 'person');
      const idOf = async (kind: string): Promise<number | undefined> =>
        (await documents.listDocuments(run.id)).find((row) => row.kind === kind)?.id;
      expect(heard).toEqual([
        { kind: 'document', key: 'run-1', document: 'requirements', id: await idOf('requirements') },
        { kind: 'document', key: 'run-1', document: 'instructions:plan', id: await idOf('instructions:plan') },
      ]);
    } finally {
      await db.close();
    }
  });

  it('runs the given step in the transaction that saves the row', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const heard: LiveChange[] = [];
      db.app.get(LiveHub).onChanged((change) => heard.push(change));
      let seen: string[] = [];

      await documents.putDocument(run, 'requirements', 'first', '', async (manager) => {
        seen = (await manager.getRepository(DocumentEntity).find({ where: { runId: run.id } })).map((row) => row.body);
      });
      await documents.putDocument(run, 'requirements', 'first', '', () => Promise.reject(new Error('not run')));
      await expect(
        documents.putDocument(run, 'requirements', 'second', '', () => Promise.reject(new Error('refused'))),
      ).rejects.toThrow('refused');

      expect(seen).toEqual(['first']);
      expect((await documents.listDocuments(run.id)).map((row) => row.body)).toEqual(['first']);
      expect(heard).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it('stores a file of a command once, and a new command writes its row even with the same body', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
      await documents.putDocument(run, 'instructions:plan', 'use tabs', 'person', undefined, 'cmd-1');
      await documents.putDocument(run, 'instructions:plan', 'use tabs', 'person', undefined, 'cmd-1');
      expect((await documents.listDocuments(run.id)).map((row) => row.path)).toEqual(['cmd-1']);
      await documents.putDocument(run, 'instructions:plan', 'use tabs', 'person', undefined, 'cmd-2');
      expect((await documents.listDocuments(run.id)).map((row) => [row.body, row.path])).toEqual([
        ['use tabs', 'cmd-1'],
        ['use tabs', 'cmd-2'],
      ]);
    } finally {
      await db.close();
    }
  });

  it('keeps who wrote a document, and an empty author for a document with none', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
      await documents.putDocument(run, 'instructions:plan', 'use tabs', 'person');
      await documents.putDocument(run, 'requirements', 'first');
      expect((await documents.listDocuments(run.id)).map((row) => [row.kind, row.author, row.path])).toEqual([
        ['instructions:plan', 'person', ''],
        ['requirements', null, ''],
      ]);
    } finally {
      await db.close();
    }
  });

  it('reads the runs whose latest document of a kind is not blank', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const runs = db.app.get(RunRepository);
      const cleared = await runs.openWaiting('run-1', '/target');
      const marked = await runs.openWaiting('run-2', '/target');
      const other = await runs.openWaiting('run-3', '/target');
      await documents.putDocument(cleared, 'stop_cleanup', 'implement');
      await documents.putDocument(cleared, 'stop_cleanup', '');
      await documents.putDocument(marked, 'stop_cleanup', 'research');
      await documents.putDocument(marked, 'error', 'boom');
      await documents.putDocument(other, 'error', 'boom');

      const found = await documents.latestNonEmptyOfKind('stop_cleanup');

      expect(found.map(({ runId, body }) => [runId, body])).toEqual([[marked.id, 'research']]);
    } finally {
      await db.close();
    }
  });

  it('reads only the latest document of the asked kinds for each of the asked runs', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const runs = db.app.get(RunRepository);
      const first = await runs.openWaiting('run-1', '/target');
      const second = await runs.openWaiting('run-2', '/target');
      const other = await runs.openWaiting('run-3', '/target');
      await documents.putDocument(first, 'subtasks', 'old plan');
      await documents.putDocument(first, 'subtasks', 'new plan');
      await documents.putDocument(first, 'error', 'first error');
      await documents.putDocument(first, 'contract', 'not asked for');
      await documents.putDocument(second, 'error', 'second error');
      await documents.putDocument(other, 'subtasks', 'not asked run');

      const meter = meterDatabase(db.app.get(DataSource));
      const read = await meter.measure(() => documents.latestDocuments([first.id, second.id], ['subtasks', 'error']));
      const found = read.result;

      expect(documentReads(read.sources)).toHaveLength(1);
      expect(found.map(({ runId, kind, body }) => [runId, kind, body])).toEqual([
        [first.id, 'subtasks', 'new plan'],
        [first.id, 'error', 'first error'],
        [second.id, 'error', 'second error'],
      ]);
      // More runs than the 999 variables an older SQLite takes in one statement.
      const many = [first.id, ...Array.from({ length: 1500 }, (_, n) => 10_000 + n)];
      expect((await documents.latestDocuments(many, ['subtasks'])).map(({ body }) => body)).toEqual(['new plan']);
      const none = await meter.measure(() => documents.latestDocuments([], ['subtasks']));
      expect([none.result, documentReads(none.sources)]).toEqual([[], []]);
      expect(await documents.latestDocuments([other.id], ['error'])).toEqual([]);
    } finally {
      await db.close();
    }
  });
  it('reads only the documents of one kind on the asked visits, oldest first', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const runs = db.app.get(RunRepository);
      const run = await runs.openWaiting('run-1', '/target');
      const other = await runs.openWaiting('run-2', '/target');
      const put = (runId: number, stepStatId: number, kind: string, body: string) =>
        db.app
          .get(DataSource)
          .getRepository(DocumentEntity)
          .insert({ runId, stepStatId, kind, attempt: 1, body, path: '', createdAt: new Date().toISOString() });
      await put(run.id, 1, 'answer_errors', 'visit 1, old');
      await put(run.id, 2, 'answer_errors', 'visit 2, not asked');
      await put(run.id, 1, 'handoff', 'visit 1, other kind');
      await put(other.id, 1, 'answer_errors', 'other run');
      await put(run.id, 1, 'answer_errors', 'visit 1, new');
      await put(run.id, 3, 'answer_errors', 'visit 3');

      expect(await documents.bodiesOfVisits(run.id, 'answer_errors', [1, 3])).toEqual([
        { stepStatId: 1, body: 'visit 1, old' },
        { stepStatId: 1, body: 'visit 1, new' },
        { stepStatId: 3, body: 'visit 3' },
      ]);
      expect(await documents.bodiesOfVisits(run.id, 'answer_errors', [])).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('reads the document of a key in one statement that joins the run', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const meter = meterDatabase(db.app.get(DataSource));
      const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
      await documents.putDocument(run, 'handoff', 'plan');
      await documents.putDocument(run, 'handoff', 'plan v2');
      const latest = await documents.latestDocument('run-1', 'handoff');
      const reads: [string, (key: string) => Promise<unknown>, unknown, unknown][] = [
        ['latestBody', (key) => documents.latestBody(key, 'handoff'), 'plan v2', null],
        ['latestDocument', (key) => documents.latestDocument(key, 'handoff'), latest, null],
        ['bodyBefore', (key) => documents.bodyBefore(key, 'handoff', latest?.id ?? 0), 'plan', null],
        ['latestStamp', (key) => documents.latestStamp(key, 'handoff'), null, null],
        ['latestCreatedAt', (key) => documents.latestCreatedAt(key, 'handoff'), latest?.createdAt, null],
      ];
      for (const [name, read, found, missing] of reads) {
        const ofRun = await meter.measure(() => read('run-1'));
        const sent = documentReads(ofRun.sources);
        expect([name, ofRun.result, sent.length, /JOIN "runs"/.test(sent[0] ?? '')]).toEqual([name, found, 1, true]);
        const ofNone = await meter.measure(() => read('no-such-run'));
        expect([name, ofNone.result, documentReads(ofNone.sources).length]).toEqual([name, missing, 1]);
      }
    } finally {
      await db.close();
    }
  });

  it('reads the latest bodies of kinds and of runs in one statement each, the same as the single reads', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const runs = db.app.get(RunRepository);
      const meter = meterDatabase(db.app.get(DataSource));
      const first = await runs.openWaiting('run-1', '/target');
      const second = await runs.openWaiting('run-2', '/target');
      await runs.openWaiting('run-3', '/target');
      await documents.putDocument(first, 'handoff', 'first, old');
      await documents.putDocument(first, 'requirements', 'first, requirements');
      await documents.putDocument(first, 'handoff', 'first, new');
      await documents.putDocument(second, 'handoff', 'second');
      await documents.putDocument(second, 'handoff', 'second, new');

      const kinds = await meter.measure(() => documents.latestBodiesOf('run-1', ['handoff', 'requirements', 'error']));
      expect(documentReads(kinds.sources)).toHaveLength(1);
      expect(Object.fromEntries(kinds.result)).toEqual({
        handoff: await documents.latestBody('run-1', 'handoff'),
        requirements: await documents.latestBody('run-1', 'requirements'),
      });
      expect(kinds.result.get('handoff')).toBe('first, new');

      const ofRuns = await meter.measure(() => documents.latestBodyOfRuns(['run-1', 'run-2', 'run-3'], 'handoff'));
      expect(documentReads(ofRuns.sources)).toHaveLength(1);
      expect(Object.fromEntries(ofRuns.result)).toEqual({
        'run-1': await documents.latestBody('run-1', 'handoff'),
        'run-2': await documents.latestBody('run-2', 'handoff'),
      });
      expect(ofRuns.result.get('run-2')).toBe('second, new');

      const none = await meter.measure(async () => [
        await documents.latestBodiesOf('run-1', []),
        await documents.latestBodyOfRuns([], 'handoff'),
      ]);
      expect(documentReads(none.sources)).toHaveLength(0);
      expect(none.result.map((found) => found.size)).toEqual([0, 0]);

      const inTransaction = await meter.measure(() =>
        db.app.get(DataSource).transaction(async (manager) => {
          await manager.getRepository(DocumentEntity).insert({
            runId: first.id,
            stepStatId: 0,
            kind: 'handoff',
            attempt: 1,
            body: 'first, in the transaction',
            path: '',
            createdAt: first.createdAt,
          });
          return documents.latestBodiesOf('run-1', ['handoff', 'requirements'], manager);
        }),
      );
      expect(documentReads(inTransaction.sources).filter((sql) => sql.startsWith('SELECT'))).toHaveLength(1);
      expect(Object.fromEntries(inTransaction.result)).toEqual({
        handoff: 'first, in the transaction',
        requirements: 'first, requirements',
      });
    } finally {
      await db.close();
    }
  });

  it('plans the latest documents of runs on the run, kind and id index without scanning documents', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const runs = db.app.get(RunRepository);
      const dataSource = db.app.get(DataSource);
      const first = await runs.openWaiting('run-1', '/target');
      const second = await runs.openWaiting('run-2', '/target');
      await documents.putDocument(first, 'subtasks', 'plan');
      await documents.putDocument(second, 'error', 'failed');
      const runner = dataSource.createQueryRunner();
      const prototype = Object.getPrototypeOf(runner) as { query: (sql: string, parameters?: unknown[]) => unknown };
      await runner.release();
      const sent: { sql: string; parameters: unknown[] }[] = [];
      const original = prototype.query;
      const spy = jest.spyOn(prototype, 'query').mockImplementation(function (
        this: unknown,
        sql: string,
        parameters?: unknown[],
        ...rest: unknown[]
      ) {
        sent.push({ sql, parameters: parameters ?? [] });
        return (original as (...args: unknown[]) => unknown).call(this, sql, parameters, ...rest);
      });
      try {
        await documents.latestDocuments([first.id, second.id], ['subtasks', 'error']);
      } finally {
        spy.mockRestore();
      }
      const seeked = sent.find(({ sql }) => sql.includes('asked_kind'));
      expect(seeked).toBeDefined();
      const plan = await queryPlan(dataSource, seeked?.sql as string, seeked?.parameters);
      expect(plan.indexes).toContain('IDX_documents_run_kind_id');
      expect(plan.sequentialScans).not.toContain('documents');
    } finally {
      await db.close();
    }
  });

  it('reads the stored versions of a kind of many runs in one statement, the same as the single read', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const runs = db.app.get(RunRepository);
      const first = await runs.openWaiting('run-1', '/target');
      const second = await runs.openWaiting('run-2', '/target');
      const idle = await runs.openWaiting('run-3', '/target');
      await documents.putDocument(first, 'subtasks', 'a');
      await documents.putDocument(second, 'subtasks', 'b');
      await documents.putDocument(first, 'subtasks', 'c');
      await documents.putDocument(first, 'other', 'd');
      const ids = [first.id, second.id, idle.id];
      const many = await meterDatabase(db.app.get(DataSource)).measure(() =>
        documents.revisionsOfKindOf(ids, 'subtasks'),
      );
      expect(documentReads(many.sources)).toHaveLength(1);
      expect([...many.result.keys()]).toEqual(ids);
      for (const id of ids) expect(many.result.get(id)).toEqual(await documents.revisionsOfKind(id, 'subtasks'));
      expect(many.result.get(first.id)?.map((revision) => revision.body)).toEqual(['a', 'c']);
      expect(many.result.get(idle.id)).toEqual([]);
      const none = await meterDatabase(db.app.get(DataSource)).measure(() =>
        documents.revisionsOfKindOf([], 'subtasks'),
      );
      expect(documentReads(none.sources)).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('reads the documents of a run by their ids, oldest first, and none of another run or of another id', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const runs = db.app.get(RunRepository);
      const run = await runs.openWaiting('run-1', '/target');
      const other = await runs.openWaiting('run-2', '/target');
      await documents.putDocument(run, 'requirements', 'first');
      await documents.putDocument(other, 'requirements', 'of another run');
      await documents.putDocument(run, 'git_refusal', 'second');
      await documents.putDocument(run, 'questions', 'third');
      const [first, second, third] = await documents.listDocuments(run.id);
      const [foreign] = await documents.listDocuments(other.id);
      expect(await documents.documentsByIds(run.id, [third.id, first.id, foreign.id])).toEqual([first, third]);
      expect(await documents.documentsByIds(run.id, [second.id])).toEqual([second]);
      expect(await documents.documentsByIds(run.id, [])).toEqual([]);
    } finally {
      await db.close();
    }
  });

  describe('stores the state with a document of an open-item kind', () => {
    const waitingAtResearch = async (db: Awaited<ReturnType<typeof repositoryDatabase>>, key: string) => {
      const runs = db.app.get(RunRepository);
      if (!(await runs.findRun(key))) await runs.openWaiting(key, '/target');
      return runs.change(key, (run) => {
        run.currentStep = 'research';
      });
    };
    const stateOf = async (db: Awaited<ReturnType<typeof repositoryDatabase>>, key: string) => {
      const { state, reason } = storedState((await db.app.get(RunRepository).findRun(key))!);
      return [state, reason?.code ?? null];
    };

    it('says waiting for a person right after a question is stored, and idle (waiting with no reason) once the run is past its questions', async () => {
      const db = await repositoryDatabase();
      try {
        const documents = db.app.get(DocumentRepository);
        const run = await waitingAtResearch(db, 'run-1');
        await documents.putDocument(run, 'questions', '- Which store?\n');
        expect(await stateOf(db, 'run-1')).toEqual(['waiting', 'NEEDS_ANSWERS']);
        await db.app.get(RunRepository).change('run-1', (row) => {
          row.currentStep = 'implement';
        });
        expect(await stateOf(db, 'run-1')).toEqual(['waiting', null]);
      } finally {
        await db.close();
      }
    });

    it('says waiting for the planner for a backlog task run', async () => {
      const db = await repositoryDatabase();
      try {
        await seedBacklogTask(db.app, 'going-1');
        const documents = db.app.get(DocumentRepository);
        const run = await waitingAtResearch(db, 'going-1');
        await documents.putDocument(run, 'questions', '- Which store?\n');
        expect(await stateOf(db, 'going-1')).toEqual(['waiting', 'ASKS_PLANNER']);
      } finally {
        await db.close();
      }
    });

    it('stops the walk up the parents at a run that is its own parent', async () => {
      const db = await repositoryDatabase();
      try {
        const run = await waitingAtResearch(db, 'run-1');
        await db.app.get(RunRepository).change('run-1', (row) => {
          row.parentRunId = row.id;
        });
        // A run below a parent is a part: only a passed-on question reaches a person, and that reads the backlog link.
        const documents = db.app.get(DocumentRepository);
        const line = { question: 'Which store?', line: 'Only you can choose.', at: '2026-01-01T00:00:00.000Z' };
        await documents.putDocument(run, ARTIFACTS.passedOn.kind, ARTIFACTS.passedOn.format([line]));
        await documents.putDocument(run, 'questions', '- Which store?\n');
        expect(await stateOf(db, 'run-1')).toEqual(['waiting', 'NEEDS_ANSWERS']);
      } finally {
        await db.close();
      }
    });

    it('says waiting for a person for a backlog task run whose question is passed on', async () => {
      const db = await repositoryDatabase();
      try {
        await seedBacklogTask(db.app, 'going-1');
        const documents = db.app.get(DocumentRepository);
        const run = await waitingAtResearch(db, 'going-1');
        const line = { question: 'Which store?', line: 'Only you can choose.', at: '2026-01-01T00:00:00.000Z' };
        await documents.putDocument(run, ARTIFACTS.passedOn.kind, ARTIFACTS.passedOn.format([line]));
        await documents.putDocument(run, 'questions', '- Which store?\n');
        expect(await stateOf(db, 'going-1')).toEqual(['waiting', 'NEEDS_ANSWERS']);
      } finally {
        await db.close();
      }
    });

    it('corrects the state for a document of an open-item kind only', async () => {
      const db = await repositoryDatabase();
      try {
        const documents = db.app.get(DocumentRepository);
        const run = await waitingAtResearch(db, 'run-1');
        await documents.putDocument(run, 'questions', '- Which store?\n');
        await db.app.get(DataSource).query("UPDATE runs SET state = 'waiting', state_reason = NULL");
        await documents.putDocument(run, 'git_refusal', 'a');
        expect(await stateOf(db, 'run-1')).toEqual(['waiting', null]);
        await documents.putDocument(run, 'questions', '- Which store?\n- And where?\n');
        expect(await stateOf(db, 'run-1')).toEqual(['waiting', 'NEEDS_ANSWERS']);
      } finally {
        await db.close();
      }
    });
  });

  it('appends the next body of a kind from the latest one, writes nothing for an unchanged body, and keeps two appends made together', async () => {
    const db = await repositoryDatabase();
    try {
      const documents = db.app.get(DocumentRepository);
      const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');

      await Promise.all([
        documents.appendLatest(run, 'answers', (latest) => `${latest}a\n`),
        documents.appendLatest(run, 'answers', (latest) => `${latest}b\n`),
      ]);
      await documents.appendLatest(run, 'answers', (latest) => latest);

      expect((await documents.bodiesOfKind(run.id, 'answers')).map((body) => body.length)).toEqual([2, 4]);
      expect(await documents.latestBody(run.key, 'answers')).toMatch(/^[ab]\n[ab]\n$/);
      expect(new Set((await documents.latestBody(run.key, 'answers'))?.split('\n'))).toEqual(new Set(['a', 'b', '']));
    } finally {
      await db.close();
    }
  });
});
