import 'reflect-metadata';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { runLogPath } from '../../core/output/run-logs';
import { repositoryVisit } from '../../history/repository.spec-helpers';
import { DocumentRepository } from '../../history/documents/document.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { DropUnusedData1796100000000 } from '../../history/migrations/1796100000000-drop-unused-data';
import { RunRepository } from '../../history/runs/run.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { save } from '../../testing/runs.spec-helpers';
import { seededBoot, storeLaunch } from '../runs-boot.spec-helpers';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { RunQueriesService } from './run-queries.service';

const LINE = `${'x'.repeat(98)}\n`;
const TEN_MB_LOG = LINE.repeat(Math.ceil((10 * 1024 * 1024) / LINE.length));
const MIB = 1024 * 1024;

async function withBigRun(
  test: (queries: RunQueriesService, app: Awaited<ReturnType<typeof seededBoot>>, root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-answer-size-'));
  const app = await seededBoot(root);
  try {
    const run = await save(app.get(RunRepository), 'proj-big', 'implement', 'waiting');
    await app.get(VisitRepository).finishVisit(run, { ...repositoryVisit(), step: 'implement' });
    const stat = await app.get(VisitRepository).finishVisit(run, { ...repositoryVisit(), step: 'checks' });
    stat.attemptId = 'att-1';
    await app.get(VisitRepository).saveStat(stat);
    await writeFile(runLogPath(root, 'proj-big', 'checks-output'), TEN_MB_LOG);
    await test(app.get(RunQueriesService), app, root);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}

const size = (answer: unknown): number => Buffer.byteLength(JSON.stringify(answer));

describe('a run with a 10 MB log', () => {
  it('answers the step with the size of the log and no body, and the route gives the file size', async () => {
    await withBigRun(async (queries) => {
      const answer = await queries.step('proj-big', 'checks');
      expect(size(answer)).toBeLessThan(200 * 1024);
      expect(answer.visits[0]).toMatchObject({
        attemptId: 'att-1',
        logBytes: TEN_MB_LOG.length,
      });
      expect(answer.visits[0].documents.map((item) => item.kind)).not.toContain('log');
      expect(await queries.stepLog('proj-big', 'checks', 'att-1')).toMatchObject({ length: TEN_MB_LOG.length });
    });
  });

  it('keeps every answer of the run API under 1 MB', async () => {
    await withBigRun(async (queries) => {
      const answers = [
        await queries.list(),
        await queries.flow('proj-big'),
        await queries.readHistory('proj-big'),
        await queries.stepEventPage('proj-big', {}),
        await queries.step('proj-big', 'implement'),
        await queries.step('proj-big', 'checks'),
        await queries.step('proj-big', 'code-review-quality'),
        // the window reads the log by its last bytes
        (await queries.stepLog('proj-big', 'checks', 'att-1', { size: String(LINE.length * 2000) })).text,
      ];
      for (const answer of answers) {
        expect(size(answer)).toBeLessThan(MIB);
      }
      expect(answers.at(-1)).toBe(LINE.repeat(2000));
    });
  });

  it('plans the queries of the run page with indexes', async () => {
    await withBigRun(async (_queries, app) => {
      // A run's documents are found through the index of run, kind and id, which starts with the run.
      const queries: [string, string, string?][] = [
        ['documents', 'run_id', 'IDX_documents_run_kind_id'],
        ['documents', 'step_stat_id'],
        ['step_stats', 'run_id'],
        ['agent_exchanges', 'step_stat_id'],
        ['resource_samples', 'step_stat_id'],
        ['http_calls', 'run_id'],
        ['loop_events', 'run_id'],
        ['flows', 'run_id'],
      ];
      for (const [table, column, index = `IDX_${table}_${column}`] of queries) {
        const plan: { detail: string }[] = await app
          .get(DataSource)
          .query(`EXPLAIN QUERY PLAN SELECT * FROM "${table}" WHERE "${column}" = 1`);
        expect(plan.map((row) => row.detail).join('\n')).toContain(`USING INDEX ${index}`);
      }
    });
  });

  it('opens the run page of a merged run after its log documents are deleted', async () => {
    await withBigRun(async (queries, app) => {
      const run = await save(app.get(RunRepository), 'proj-merged', 'implement', 'done');
      await app.get(DataSource).query(`UPDATE runs SET merge_outcome = ? WHERE id = ?`, ['{"merged":{}}', run.id]);
      // A visit's money and tokens are the sums of the calls it holds.
      const calls = app.get(AgentCallRepository);
      const call = await calls.open({
        kind: 'call',
        startedAt: '2026-01-01T00:00:00.000Z',
        resumed: false,
        runtime: 'claude',
        model: 'm',
        requestText: '',
      });
      await calls.addRequest(call, {
        model: 'm',
        input: 10,
        cacheRead: 0,
        cacheWrite: 0,
        output: 5,
        usd: 1.5,
        price: {},
      });
      await app.get(VisitRepository).finishVisit(run, {
        ...repositoryVisit(),
        step: 'implement',
        callIds: [call],
        documents: [
          { kind: 'log', fileName: '', body: 'old one\nold two' },
          { kind: 'report', fileName: '', body: 'the report' },
        ],
      });
      const dataSource = app.get(DataSource);
      const queryRunner = dataSource.createQueryRunner();
      try {
        await new DropUnusedData1796100000000().up(queryRunner);
      } finally {
        await queryRunner.release();
      }
      const step = await queries.step('proj-merged', 'implement');
      expect(step.visits[0]).toMatchObject({ usd: 1.5, tokensIn: 10, tokensOut: 5 });
      const history = await queries.readHistory('proj-merged');
      expect(history.documents.map((item) => item.kind)).toEqual(['report']);
      expect(await app.get(DocumentRepository).listDocuments(run.id)).toEqual([
        expect.objectContaining({ kind: 'report' }),
      ]);
    });
  });

  it('marks a pipeline return that no check covers in the history', async () => {
    await withBigRun(async (queries, app) => {
      const run = await save(app.get(RunRepository), 'proj-ci', 'implement', 'waiting');
      const events = app.get(EventRepository);
      await events.recordLoop(run, 'pipeline', 1, 'CI job docker failed; no check covers it', {
        ciOnly: true,
        jobs: ['docker'],
      });
      await events.recordLoop(run, 'pipeline', 2, 'g/p lint', { ciOnly: false, jobs: ['lint'] });
      await events.recordLoop(run, 'checks', 1, 'required checks failed');
      const history = await queries.readHistory('proj-ci');
      expect(history.loops.map((loop) => loop.ciOnly)).toEqual([true, undefined, undefined]);
    });
  });

  it.each(['code-review-quality', 'code-review-security'])(
    'sizes the stored %s visit by its stored messages and lists it in the history by its attempt',
    async (step) => {
      await withBigRun(async (queries, app) => {
        const run = await save(app.get(RunRepository), 'proj-angle', 'implement', 'waiting');
        const callId = await seedCall(app.get(AgentCallRepository), { runKey: 'proj-angle', step, attemptId: 'att-9' });
        await app.get(VisitRepository).finishVisit(run, { ...repositoryVisit(), step, callIds: [callId] });
        await storeLaunch(app, run, step, { launched: true, ended: true, said: ['one', 'two', 'three'] }, 'att-9');
        const visit = (await queries.step('proj-angle', step)).visits[0];
        // The size is that of the stored messages: no output file is read.
        expect(visit).toMatchObject({ attemptId: 'att-9', logBytes: 13 });
        const history = await queries.readHistory('proj-angle');
        expect(history.stats.find((stat) => stat.step === step)).toMatchObject({ attemptId: 'att-9' });
      });
    },
  );

  it.each(['implement', 'code-review-quality'])('shows the effort a stored %s visit ran with', async (step) => {
    await withBigRun(async (queries, app) => {
      const run = await save(app.get(RunRepository), 'proj-effort', 'implement', 'waiting');
      await app
        .get(VisitRepository)
        .finishVisit(run, { ...repositoryVisit(), step, effort: 'high', effortNote: 'epic' });
      const visit = (await queries.step('proj-effort', step)).visits[0];
      expect(visit).toMatchObject({ effort: 'high', effortNote: 'epic' });
    });
  });

  it('leaves the effort out of a stored visit that ran at the default', async () => {
    await withBigRun(async (queries) => {
      const visit = (await queries.step('proj-big', 'implement')).visits[0];
      expect('effort' in visit).toBe(false);
      expect('effortNote' in visit).toBe(false);
    });
  });
});
