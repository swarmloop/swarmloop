import { DataSource } from 'typeorm';
import { reportOf } from '../../testing/query-count.spec-helpers';
import { judge } from '../database/query-budget';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { DocumentRepository } from '../documents/document.repository';
import { KeptNeedsRepository } from '../stats/kept-needs.repository';
import { DocumentEntity, ResourceSampleEntity, RunEntity, StepStatEntity } from '../entities';
import { quarterOf } from '../kept-figures/figure-writes';
import { repositoryDatabase, repositoryPaidCall, repositoryVisit } from '../repository.spec-helpers';
import { activeDurationMs, toDurationParts } from '../runs/reads/active-duration';
import type { DocumentDraft, SampleDraft, VisitDraft } from './visit';
import { insertVisit, LIMIT_VISIT, nextAttempt, tablesOf } from './visit-insert';

const VISIT_END = { kind: 'visit end', name: 'visit end' } as const;
const WAVE_START = '2026-01-01T00:00:00.000Z';

function run(key: string, extra: Partial<RunEntity> = {}): Partial<RunEntity> {
  return {
    key,
    status: 'running',
    currentStep: 'implement',
    runtime: 'claude',
    codeHost: '',
    createdAt: WAVE_START,
    updatedAt: WAVE_START,
    stepStartedAt: WAVE_START,
    ...extra,
  };
}

async function database() {
  const db = await repositoryDatabase();
  const data = db.app.get(DataSource);
  const store = (saved: RunEntity, draft: Partial<VisitDraft>, held?: RunEntity) =>
    data.transaction((manager) =>
      insertVisit(
        tablesOf(manager),
        db.app.get(AgentCallRepository),
        db.app.get(DocumentRepository),
        db.app.get(KeptNeedsRepository),
        saved,
        { ...repositoryVisit(), document: null, ...draft },
        null,
        held,
      ),
    );
  return { db, data, store };
}

async function activeMsOf(data: DataSource, runId: number): Promise<number> {
  const [found] = await data.query<{ active_ms: number }[]>('SELECT active_ms FROM runs WHERE id = $1', [runId]);
  return found.active_ms;
}

describe('insertVisit kept figures', () => {
  it('adds a reviewer wave and its code-review row to the active time as activeDurationMs totals them', async () => {
    const { db, data, store } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-wave') as RunEntity);
      await store(saved, { step: 'code-review-a', durationMs: 1000 });
      await store(saved, { step: 'code-review-b', durationMs: 3000 });
      await store(saved, { step: 'code-review', durationMs: 500 });
      expect(await activeMsOf(data, saved.id)).toBe(3000);
      await store(saved, { step: 'code-review-c', durationMs: 5000 });

      const stats = await data.getRepository(StepStatEntity).find({ where: { runId: saved.id }, order: { id: 'ASC' } });
      const counted = activeDurationMs(toDurationParts(stats, new Map(stats.map((stat) => [stat.id, stat.reportMs]))));
      expect(counted).toBe(5000);
      expect(await activeMsOf(data, saved.id)).toBe(counted);
    } finally {
      await db.close();
    }
  });

  it('adds only its own part to the active time, without reading the run’s other step rows', async () => {
    const { db, data, store } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-delta') as RunEntity);
      await store(saved, { step: 'implement', durationMs: 1000 });
      await data.query('UPDATE step_stats SET duration_ms = 999999 WHERE run_id = $1', [saved.id]);
      await store(saved, { step: 'implement', durationMs: 2000 });
      expect(await activeMsOf(data, saved.id)).toBe(3000);
    } finally {
      await db.close();
    }
  });

  it('adds the agent of each visit to its run once: its own, else the run’s', async () => {
    const { db, data, store } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-agents') as RunEntity);
      const runtimesOf = async () =>
        (await data.query<{ runtimes: string[] }[]>('SELECT runtimes FROM runs WHERE id = $1', [saved.id]))[0].runtimes;
      await store(saved, { step: 'implement', durationMs: 10, runtime: 'codex' });
      expect(await runtimesOf()).toEqual(['codex']);
      await store(saved, { step: 'check', durationMs: 10, runtime: null });
      expect(await runtimesOf()).toEqual(['codex', 'claude']);
      await store(saved, { step: 'review', durationMs: 10, runtime: 'codex' });
      await store(saved, { step: 'review', durationMs: 10, runtime: '' });
      expect(await runtimesOf()).toEqual(['codex', 'claude']);
    } finally {
      await db.close();
    }
  });

  it('adds the spend of a visit with no runtime to its quarter row under the run’s runtime', async () => {
    const { db, data, store } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-no-runtime') as RunEntity);
      const paid = await repositoryPaidCall(db.app, { runKey: saved.key }, 0.5);

      await store(saved, { step: 'implement', runtime: null, durationMs: 100, callIds: [paid] });

      const quarters = await data.query<{ runtime: string; usd: number }[]>(
        `SELECT runtime, usd FROM figure_quarters WHERE step = 'implement'`,
      );
      expect(quarters).toEqual([{ runtime: 'claude', usd: 0.5 }]);
    } finally {
      await db.close();
    }
  });

  it('adds the shell edits of two visits of one run up in the run', async () => {
    const { db, data, store } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-edits') as RunEntity);

      await store(saved, { step: 'implement', durationMs: 100, shellEdits: 2 });
      await store(saved, { step: 'implement', durationMs: 100, shellEdits: 3 });

      const [stored] = await data.query<{ shell_edits: number }[]>('SELECT shell_edits FROM runs WHERE id = $1', [
        saved.id,
      ]);
      expect(stored.shell_edits).toBe(5);
    } finally {
      await db.close();
    }
  });

  it('adds a visit that ran no agent to the visits of its quarter row but not to its agent visits or agent time', async () => {
    const { db, data, store } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-commands') as RunEntity);
      const finishedAt = '2026-01-01T10:07:00.000Z';

      await store(saved, {
        step: 'checks',
        model: null,
        tokensIn: 0,
        tokensOut: 0,
        usd: 0,
        durationMs: 900,
        finishedAt,
      });
      await store(saved, {
        step: 'checks',
        model: null,
        tokensIn: 0,
        tokensOut: 0,
        usd: 0,
        durationMs: 100,
        finishedAt,
      });
      const paid = await repositoryPaidCall(db.app, { runKey: saved.key }, 1);
      await store(saved, { step: 'checks', model: null, durationMs: 300, finishedAt, callIds: [paid] });

      const [quarter] = await data.query<Record<string, unknown>[]>(
        `SELECT visits, agent_visits, agent_ms, agent_ms_of_agents FROM figure_quarters WHERE step = 'checks'`,
      );
      expect(quarter).toMatchObject({ visits: 3, agent_visits: 1, agent_ms: 1300, agent_ms_of_agents: 300 });
    } finally {
      await db.close();
    }
  });

  it('keeps an agent visit’s count at 1 when a limited launch that ran no agent shares its quarter row', async () => {
    const { db, data, store } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-limited-idle') as RunEntity);
      const finishedAt = '2026-01-01T10:07:00.000Z';
      const paid = await repositoryPaidCall(db.app, { runKey: saved.key }, 1);

      await store(saved, { step: 'implement', model: null, durationMs: 400, finishedAt, callIds: [paid] });
      await store(saved, { step: 'implement', model: null, durationMs: 100, finishedAt, ...LIMIT_VISIT });

      const quarters = await data.query<Record<string, unknown>[]>(
        `SELECT visits, agent_visits, agent_ms_of_agents, limits FROM figure_quarters WHERE step = 'implement'`,
      );
      expect(quarters).toHaveLength(1);
      expect(quarters[0]).toMatchObject({
        visits: 2,
        agent_visits: 1,
        agent_ms_of_agents: 400,
        limits: { 'interrupted|RUNTIME_LIMIT': 1 },
      });
    } finally {
      await db.close();
    }
  });

  it('adds a limited agent launch’s spend and limit to its quarter row but not to its agent visits or agent time', async () => {
    const { db, data, store } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-limited-agent') as RunEntity);
      const paid = await repositoryPaidCall(db.app, { runKey: saved.key }, 0.5);

      await store(saved, {
        step: 'implement',
        model: 'model-x',
        durationMs: 700,
        finishedAt: '2026-01-01T10:07:00.000Z',
        callIds: [paid],
        ...LIMIT_VISIT,
      });

      const [quarter] = await data.query<Record<string, unknown>[]>(
        `SELECT usd, visits, agent_ms, agent_visits, agent_ms_of_agents, limits FROM figure_quarters WHERE step = 'implement'`,
      );
      expect(quarter).toMatchObject({
        visits: 1,
        agent_ms: 700,
        agent_visits: 0,
        agent_ms_of_agents: 0,
        limits: { 'interrupted|RUNTIME_LIMIT': 1 },
      });
      expect(Number(quarter.usd)).toBe(0.5);
    } finally {
      await db.close();
    }
  });

  it('adds the visit’s money, tokens, agent time and limit to the quarter row of its finish and split', async () => {
    const { db, data, store } = await database();
    try {
      const [epic] = await data
        .getRepository(RunEntity)
        .save([run('epic', { backlogId: 4, milestoneId: 9 }) as RunEntity]);
      const subtask = await data
        .getRepository(RunEntity)
        .save(run('subtask', { parentRunId: epic.id, runtime: 'codex' }) as RunEntity);
      const first = await repositoryPaidCall(db.app, { runKey: subtask.key }, 0.5);
      const second = await repositoryPaidCall(db.app, { runKey: subtask.key }, 0.25);
      const finishedAt = '2026-01-01T10:07:00.000Z';

      await store(subtask, {
        step: 'implement',
        model: 'model-x',
        effort: 'high',
        durationMs: 700,
        finishedAt,
        status: 'failed',
        killReason: 'idle',
        callIds: [first, second],
      });

      const quarters = await data.query<Record<string, unknown>[]>('SELECT * FROM figure_quarters');
      expect(quarters).toHaveLength(1);
      expect(quarters[0]).toMatchObject({
        at: quarterOf(finishedAt),
        backlog_id: 4,
        milestone_id: 9,
        step: 'implement',
        runtime: 'codex',
        model: 'model-x',
        effort: 'high',
        usd: 0.75,
        agent_ms: 700,
        agent_ms_of_agents: 700,
        active_ms: 700,
        visits: 1,
        agent_visits: 1,
        limits: { 'failed|idle': 1 },
      });
      expect(Number(quarters[0].tokens_in)).toBe(12);
      expect(Number(quarters[0].tokens_out)).toBe(8);
    } finally {
      await db.close();
    }
  });

  it('adds its active time to the epic and the scope totals, and its shell edits to the run', async () => {
    const { db, data, store } = await database();
    try {
      const [epic] = await data
        .getRepository(RunEntity)
        .save([run('epic', { backlogId: 4, milestoneId: 9 }) as RunEntity]);
      const subtask = await data.getRepository(RunEntity).save(run('subtask', { parentRunId: epic.id }) as RunEntity);

      await store(subtask, { step: 'implement', durationMs: 1200, shellEdits: 3 });

      const [parent] = await data.query<{ subtasks_active_ms: number }[]>(
        'SELECT subtasks_active_ms FROM runs WHERE id = $1',
        [epic.id],
      );
      expect(parent.subtasks_active_ms).toBe(1200);
      const totals = await data.query<{ scope: string; active_ms: number }[]>(
        'SELECT scope, active_ms FROM figure_totals ORDER BY scope',
      );
      expect(totals.map((total) => [total.scope, Number(total.active_ms)])).toEqual([
        ['all', 1200],
        ['backlog:4', 1200],
        ['milestone:9', 1200],
      ]);
      const [stored] = await data.query<{ shell_edits: number }[]>('SELECT shell_edits FROM runs WHERE id = $1', [
        subtask.id,
      ]);
      expect(stored.shell_edits).toBe(3);
    } finally {
      await db.close();
    }
  });

  it('adds no money or tokens to the scope totals, which only the call writer adds to', async () => {
    const { db, data, store } = await database();
    try {
      const [epic] = await data
        .getRepository(RunEntity)
        .save([run('epic', { backlogId: 4, milestoneId: 9 }) as RunEntity]);
      const call = await repositoryPaidCall(db.app, { runKey: epic.key }, 0.5);
      // A row the call writer has not made yet counts as zero, so this holds whether or not it keeps a call's money.
      const totalsOf = async () => {
        const found = await data.query<Record<string, string | number>[]>(
          'SELECT scope, task_usd, planner_usd, tokens, active_ms FROM figure_totals',
        );
        return new Map(
          found.map((total) => [
            total.scope,
            {
              money: [Number(total.task_usd), Number(total.planner_usd), Number(total.tokens)],
              activeMs: Number(total.active_ms),
            },
          ]),
        );
      };
      const before = await totalsOf();

      await store(epic, { step: 'implement', durationMs: 1000, callIds: [call] });

      const after = await totalsOf();
      for (const scope of ['all', 'backlog:4', 'milestone:9']) {
        expect(after.get(scope)?.activeMs).toBe((before.get(scope)?.activeMs ?? 0) + 1000);
        expect(after.get(scope)?.money).toEqual(before.get(scope)?.money ?? [0, 0, 0]);
      }
    } finally {
      await db.close();
    }
  });

  it('keeps the browser renderer’s samples out of the visit’s CPU and memory figures but stores them', async () => {
    const { db, data, store } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-renderer') as RunEntity);
      const at = WAVE_START;
      await store(saved, {
        step: 'checks',
        samples: [
          { sampledAt: at, cpuPercent: 10, rssBytes: 100, source: '0' },
          { sampledAt: at, cpuPercent: 30, rssBytes: 300, source: '0' },
          { sampledAt: at, cpuPercent: 400, rssBytes: 9000, source: 'renderer:0' },
        ],
      });
      const [stat] = await data.getRepository(StepStatEntity).find({ where: { runId: saved.id } });
      expect([stat.cpuAvg, stat.cpuPeak, stat.memAvg, stat.memPeak]).toEqual([20, 30, 200, 300]);
      const stored = await data.getRepository(ResourceSampleEntity).find({ where: { stepStatId: stat.id } });
      expect(stored.map((sample) => sample.source).sort()).toEqual(['0', '0', 'renderer:0']);
    } finally {
      await db.close();
    }
  });
});

function samplesOf(count: number): SampleDraft[] {
  return Array.from({ length: count }, (_, index) => ({
    sampledAt: `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
    cpuPercent: index + 0.5,
    rssBytes: 1000 + index,
    source: index % 2 === 0 ? 'agent' : 'container',
  }));
}

const FIRST_DOCUMENTS: DocumentDraft[] = [
  { kind: 'a', fileName: '', body: 'a first' },
  { kind: 'b', fileName: '', body: 'b same' },
  { kind: 'c', fileName: '', body: 'c same', perVisit: true },
];

const NEXT_DOCUMENTS: DocumentDraft[] = [
  { kind: 'a', fileName: '', body: 'a changed' },
  { kind: 'b', fileName: '', body: 'b same' },
  { kind: 'c', fileName: '', body: 'c same', perVisit: true },
];

describe('insertVisit stores an ended visit', () => {
  it('sends the same statements, within 20 and with no finding, for 1 and for 50 samples', async () => {
    const { db, data, store } = await database();
    try {
      const counts: number[] = [];
      for (const count of [1, 50]) {
        const saved = await data.getRepository(RunEntity).save(run(`run-end-${count}`) as RunEntity);
        await store(saved, { step: 'implement', samples: samplesOf(1), documents: FIRST_DOCUMENTS });

        const samples = samplesOf(count);
        const { result, report } = await reportOf(VISIT_END, () =>
          store(saved, { step: 'implement', samples, documents: NEXT_DOCUMENTS }),
        );

        counts.push(report.statements.length);
        expect(judge(report)).toEqual([]);
        // The latest bodies are read once, joined to the run, inside the transaction.
        const texts = report.statements.map(({ text }) => text);
        const reads = texts.flatMap((text, index) =>
          text.startsWith('SELECT') && text.includes('"documents"') ? [index] : [],
        );
        expect(reads).toHaveLength(1);
        expect(texts[reads[0]]).toContain('"runs"');
        expect(reads[0]).toBeGreaterThan(texts.findIndex((text) => /^\s*(BEGIN|START TRANSACTION)/i.test(text)));
        expect(reads[0]).toBeLessThan(texts.findIndex((text) => /^\s*COMMIT\b/i.test(text)));
        const stored = await data.getRepository(ResourceSampleEntity).find({
          where: { stepStatId: result.stat.id },
          order: { id: 'ASC' },
        });
        expect(
          stored.map(({ sampledAt, cpuPercent, rssBytes, source }) => ({ sampledAt, cpuPercent, rssBytes, source })),
        ).toEqual(samples);
        const documents = await data
          .getRepository(DocumentEntity)
          .find({ where: { stepStatId: result.stat.id }, order: { id: 'ASC' } });
        expect(documents.map(({ kind, body, attempt, createdAt }) => [kind, body, attempt, createdAt])).toEqual([
          ['a', 'a changed', 2, result.stat.finishedAt],
          ['c', 'c same', 2, result.stat.finishedAt],
        ]);
        expect(result.documents).toEqual(documents.map(({ id, kind }) => ({ id, kind })));
      }
      expect(counts[0]).toBe(counts[1]);
      expect(counts[0]).toBeLessThanOrEqual(20);
    } finally {
      await db.close();
    }
  });

  it('works the visit figures out of the run row the caller holds, without reading the run', async () => {
    const { db, data, store } = await database();
    try {
      const [read, held] = await data
        .getRepository(RunEntity)
        .save([1, 2].map((backlogId) => run(`run-held-${backlogId}`, { backlogId }) as RunEntity));
      const draft = { step: 'implement', durationMs: 1000, samples: samplesOf(3) };
      await store(read, draft);
      await store(held, draft);

      const ofRun = async (saved: RunEntity, row?: RunEntity) => {
        const { report } = await reportOf(VISIT_END, () => store(saved, { ...draft, durationMs: 2500 }, row));
        const texts = report.statements.map(({ text }) => text);
        const active = texts.findIndex((text) => text.startsWith('UPDATE "runs"') || text.startsWith('UPDATE runs'));
        const [kept] = await data.query<{ active_ms: number; active_parts: unknown }[]>(
          'SELECT active_ms, active_parts FROM runs WHERE id = $1',
          [saved.id],
        );
        const totals = await data.query<{ active_ms: number }[]>(
          'SELECT active_ms FROM figure_totals WHERE scope = $1',
          [`backlog:${saved.backlogId}`],
        );
        return {
          readsRun: texts.slice(0, active).some((text) => /SELECT[\s\S]*FROM "?runs"?/.test(text)),
          kept,
          totals,
        };
      };
      const fromRead = await ofRun(read);
      const fromHeld = await ofRun(held, await data.getRepository(RunEntity).findOneByOrFail({ id: held.id }));

      expect(fromRead.readsRun).toBe(true);
      expect(fromHeld.readsRun).toBe(false);
      expect(fromHeld.kept).toEqual(fromRead.kept);
      expect(fromHeld.totals).toEqual(fromRead.totals);
      expect(fromHeld.kept.active_ms).toBe(3500);
    } finally {
      await db.close();
    }
  });

  it('compares a second draft of one kind with the first one of the visit, as separate drafts would be', async () => {
    const { db, data, store } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-same-kind') as RunEntity);
      await store(saved, { documents: [{ kind: 'a', fileName: '', body: 'one' }] });

      const { result } = await reportOf(VISIT_END, () =>
        store(saved, {
          documents: [
            { kind: 'a', fileName: '', body: 'two' },
            { kind: 'a', fileName: '', body: 'two' },
            { kind: 'a', fileName: '', body: 'one' },
          ],
        }),
      );

      const bodies = await data
        .getRepository(DocumentEntity)
        .find({ where: { stepStatId: result.stat.id }, order: { id: 'ASC' } });
      expect(bodies.map(({ body }) => body)).toEqual(['two', 'one']);
    } finally {
      await db.close();
    }
  });

  it('numbers the attempts of a step with one query, leaving a provider limit out', async () => {
    const { db, data, store } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-attempts') as RunEntity);
      const attempts: number[] = [];
      for (const draft of [{}, LIMIT_VISIT, { status: 'interrupted', killReason: null }, {}]) {
        attempts.push((await store(saved, { step: 'implement', ...draft })).stat.attempt);
      }
      expect(attempts).toEqual([1, 2, 2, 3]);

      const { result, report } = await reportOf(VISIT_END, () =>
        nextAttempt(data.getRepository(StepStatEntity), saved.id, 'implement'),
      );
      expect(result).toBe(4);
      expect(report.statements).toHaveLength(1);
    } finally {
      await db.close();
    }
  });
});
