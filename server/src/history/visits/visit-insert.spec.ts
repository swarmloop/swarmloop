import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { ResourceSampleEntity, RunEntity, StepStatEntity } from '../entities';
import { quarterOf } from '../kept-figures/figure-writes';
import { repositoryDatabase, repositoryPaidCall, repositoryVisit } from '../repository.spec-helpers';
import { activeDurationMs, toDurationParts } from '../runs/reads/active-duration';
import type { VisitDraft } from './visit';
import { insertVisit, LIMIT_VISIT, tablesOf } from './visit-insert';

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
  const store = (saved: RunEntity, draft: Partial<VisitDraft>) =>
    data.transaction((manager) =>
      insertVisit(
        tablesOf(manager),
        db.app.get(AgentCallRepository),
        saved,
        { ...repositoryVisit(), document: null, ...draft },
        null,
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
