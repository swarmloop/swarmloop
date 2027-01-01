import { DataSource } from 'typeorm';
import { AgentCallRepository } from '../agent-calls/agent-call.repository';
import { DocumentRepository } from '../documents/document.repository';
import { KeptNeedsRepository } from '../stats/kept-needs.repository';
import { EventRepository } from '../documents/event.repository';
import { RunEntity } from '../entities';
import { repositoryDatabase, repositoryOpenRow, repositoryPaidCall, repositoryVisit } from '../repository.spec-helpers';
import { RunRemoval } from '../runs/run-removal';
import { insertVisit, tablesOf } from '../visits/visit-insert';
import { addOutcomeChange, lockOutcome } from './run-outcome';
import { takeBackRun } from './run-takeback';

type Database = Awaited<ReturnType<typeof repositoryDatabase>>;

const START = '2026-01-01T00:00:00.000Z';

function runRow(key: string, extra: Partial<RunEntity> = {}): RunEntity {
  return {
    key,
    status: 'running',
    currentStep: 'implement',
    runtime: 'claude',
    codeHost: '',
    createdAt: START,
    updatedAt: START,
    stepStartedAt: START,
    backlogId: 4,
    milestoneId: 9,
    ...extra,
  } as RunEntity;
}

/** What a run has done on the way: calls, visits and returns, each through its own writer. */
async function work(db: Database, run: RunEntity, usd: number): Promise<void> {
  const data = db.app.get(DataSource);
  const first = await repositoryPaidCall(db.app, { runKey: run.key }, usd);
  const second = await repositoryPaidCall(db.app, { runKey: run.key }, usd / 2);
  for (const [step, durationMs, callIds] of [
    ['implement', 1000, [first]],
    ['code-review-a', 400, [second]],
    ['code-review', 100, []],
  ] as const) {
    await data.transaction((manager) =>
      insertVisit(
        tablesOf(manager),
        db.app.get(AgentCallRepository),
        db.app.get(DocumentRepository),
        db.app.get(KeptNeedsRepository),
        run,
        { ...repositoryVisit(), document: null, step, durationMs, callIds: [...callIds] },
        null,
      ),
    );
  }
  await db.app.get(EventRepository).recordLoop(run, 'review', 1, 'review_quality', {});
  await db.app.get(EventRepository).recordLoop(run, 'checks', 1, 'lint', { commands: ['lint'] });
}

/** Moves a run to done merged through the one writer of outcomes. */
async function merge(data: DataSource, runId: number): Promise<void> {
  await data.transaction(async (manager) => {
    const before = await lockOutcome(manager, runId);
    await manager.update(
      RunEntity,
      { id: runId },
      { status: 'done', state: 'done', mergeOutcome: JSON.stringify({ merged: {} }), doneAt: START, endedAt: START },
    );
    await addOutcomeChange(manager, runId, before ?? {});
  });
}

interface Family {
  epic: RunEntity;
  keptSub: RunEntity;
  goneSub?: RunEntity;
  goneTop?: RunEntity;
  goneChild?: RunEntity;
}

/**
 * An epic with a subtask that stays, merged; with `removed`, also a subtask of the epic that goes, and a merged epic
 * of its own that is dearer than the first and goes with its subtask.
 */
async function seed(db: Database, removed: boolean): Promise<Family> {
  const data = db.app.get(DataSource);
  const runs = data.getRepository(RunEntity);
  const epic = await runs.save(runRow('epic'));
  const keptSub = await runs.save(runRow('kept-sub', { parentRunId: epic.id }));
  await work(db, epic, 1);
  await work(db, keptSub, 2);
  await merge(data, keptSub.id);
  if (!removed) {
    await merge(data, epic.id);
    return { epic, keptSub };
  }
  const goneSub = await runs.save(runRow('gone-sub', { parentRunId: epic.id }));
  const goneTop = await runs.save(runRow('gone-top'));
  const goneChild = await runs.save(runRow('gone-child', { parentRunId: goneTop.id }));
  await work(db, goneSub, 4);
  await work(db, goneTop, 8);
  await work(db, goneChild, 16);
  for (const { id } of [goneSub, goneChild]) await merge(data, id);
  await merge(data, epic.id);
  await merge(data, goneTop.id);
  return { epic, keptSub, goneSub, goneTop, goneChild };
}

/** The kept figures, without the rows that hold nothing and the ids that only name them. */
async function kept(data: DataSource): Promise<unknown> {
  const held = (row: Record<string, unknown>, keys: string[]): boolean =>
    Object.entries(row).some(([name, value]) => {
      if (keys.includes(name) || name === 'id') return false;
      return typeof value === 'object' && value !== null ? Object.keys(value).length > 0 : Number(value) !== 0;
    });
  const quarters = await data.query<Record<string, unknown>[]>('SELECT * FROM figure_quarters ORDER BY id');
  const totals = await data.query<Record<string, unknown>[]>('SELECT * FROM figure_totals ORDER BY scope');
  const columns = await data.query<Record<string, unknown>[]>(
    `SELECT key, spent_usd, tokens, returns, active_ms, subtasks_usd, subtasks_tokens, subtasks_returns, subtasks_active_ms,
       subtasks_shell_edits FROM runs WHERE key IN ('epic', 'kept-sub') ORDER BY key`,
  );
  const keys = ['at', 'backlog_id', 'milestone_id', 'step', 'runtime', 'model', 'effort', 'scope', 'priciest_epic_key'];
  const plain = (row: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(row).filter(([name]) => name !== 'id'));
  return {
    quarters: quarters.filter((row) => held(row, keys)).map(plain),
    totals: totals.filter((row) => held(row, keys)).map(plain),
    columns,
  };
}

describe('takeBackRun', () => {
  it('leaves the kept figures as if the runs that RunRemoval drops had never been', async () => {
    const [before, after] = [await repositoryDatabase(), await repositoryDatabase()];
    try {
      const family = await seed(before, true);
      for (const run of [family.keptSub, family.goneSub, family.goneTop]) {
        if (run) await repositoryOpenRow(before.app, run.id, 'implement', 'running');
      }
      const removal = before.app.get(RunRemoval);
      for (const run of [family.goneSub, family.goneChild, family.goneTop]) await removal.remove(run as RunEntity);
      await seed(after, false);
      expect(await kept(before.app.get(DataSource))).toEqual(await kept(after.app.get(DataSource)));
    } finally {
      await before.close();
      await after.close();
    }
  });

  it('works the priciest epic out again from the epics merged that are left', async () => {
    const db = await repositoryDatabase();
    try {
      const family = await seed(db, true);
      const data = db.app.get(DataSource);
      const priciest = () =>
        data.query<{ priciest_epic_key: string }[]>(`SELECT priciest_epic_key FROM figure_totals WHERE scope = 'all'`);
      expect(await priciest()).toEqual([{ priciest_epic_key: 'gone-top' }]);
      const removal = db.app.get(RunRemoval);
      await removal.remove(family.goneChild as RunEntity);
      await removal.remove(family.goneTop as RunEntity);
      expect(await priciest()).toEqual([{ priciest_epic_key: 'epic' }]);
    } finally {
      await db.close();
    }
  });

  it('keeps the shell edits of a part on its epic, and takes them back with the part', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const epic = await data.getRepository(RunEntity).save(runRow('epic'));
      const part = await data.getRepository(RunEntity).save(runRow('part', { parentRunId: epic.id }));
      await data.transaction((manager) =>
        insertVisit(
          tablesOf(manager),
          db.app.get(AgentCallRepository),
          db.app.get(DocumentRepository),
          db.app.get(KeptNeedsRepository),
          part,
          { ...repositoryVisit(), document: null, step: 'implement', shellEdits: 5, callIds: [] },
          null,
        ),
      );
      const subtasksShellEdits = () =>
        data.query<{ subtasks_shell_edits: number }[]>(`SELECT subtasks_shell_edits FROM runs WHERE id = $1`, [
          epic.id,
        ]);
      expect(await subtasksShellEdits()).toEqual([{ subtasks_shell_edits: 5 }]);

      await db.app.get(RunRemoval).remove(part);
      expect(await subtasksShellEdits()).toEqual([{ subtasks_shell_edits: 0 }]);
    } finally {
      await db.close();
    }
  });

  it('takes nothing off the totals of a run it does not know', async () => {
    const db = await repositoryDatabase();
    try {
      const family = await seed(db, false);
      const data = db.app.get(DataSource);
      const figures = await kept(data);
      await data.transaction((manager) => takeBackRun(manager, family.epic.id + 1000));
      expect(await kept(data)).toEqual(figures);
    } finally {
      await db.close();
    }
  });
});
