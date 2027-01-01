import type { DataSource } from 'typeorm';
import { FlowEntity, RunEntity, StepStatEntity } from './entities';
import { followRun, setOpenStatus } from './step-status';
import { database, openOf, rowsOf, run, visitRow } from './step-status.spec-helpers';

const BEFORE = '2026-01-01T00:00:00.000Z';
const REBASED = '2026-01-01T01:00:00.000Z';

type Facts = { status: string; currentStep: string; activeAttempt: null };

function at(currentStep: string, status = 'running'): Facts {
  return { status, currentStep, activeAttempt: null };
}

/** A stored document, kept by a visit of its own (a document belongs to a visit). */
async function document(data: DataSource, runId: number, kind: string, body: string): Promise<void> {
  const visit = await data.getRepository(StepStatEntity).save(visitRow(runId, 'requirements', 'done'));
  await data.query(
    `INSERT INTO documents (run_id, step_stat_id, kind, attempt, body, path, created_at) VALUES ($1, $2, $3, 1, $4, '', $5)`,
    [runId, visit.id, kind, body, BEFORE],
  );
}

/** A run that moves from `from` to `to`, with the documents given, after `seed` wrote its rows. Returns its unfinished rows. */
async function moved(
  key: string,
  from: string,
  to: string,
  options: { docs?: [string, string][]; seed?: (data: DataSource, saved: RunEntity) => Promise<void> } = {},
): Promise<Record<string, string>> {
  const { db, data } = await database();
  try {
    const saved = await data.getRepository(RunEntity).save(run(key, { currentStep: to }) as RunEntity);
    for (const [kind, body] of options.docs ?? []) await document(data, saved.id, kind, body);
    await options.seed?.(data, saved);
    await data.transaction((manager) => followRun(manager, at(from), { ...saved, ...at(to) }));
    return await openOf(data, saved.id);
  } finally {
    await db.close();
  }
}

describe('code review is never written done without a verdict', () => {
  it('stores skipped for a code review the run passes with no verdict, and done with a report or a decision', async () => {
    expect((await moved('verdict-none', 'code-review', 'commit'))['code-review']).toBe('skipped');
    expect(
      (await moved('verdict-report', 'code-review', 'commit', { docs: [['review_report', '- ok\n']] }))['code-review'],
    ).toBe('done');
    expect(
      (
        await moved('verdict-result', 'code-review', 'commit', {
          docs: [['review_code_result', '{"decision":"ok","review":""}']],
        })
      )['code-review'],
    ).toBe('done');
    expect(
      (
        await moved('verdict-rendered', 'code-review', 'commit', {
          docs: [['review_quality', 'notes\n**decision: return**\n']],
        })
      )['code-review'],
    ).toBe('done');
    expect(
      (await moved('verdict-blank', 'code-review', 'commit', { docs: [['review_report', '  \n']] }))['code-review'],
    ).toBe('skipped');
  });

  it('stores skipped for a run inserted past code review', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('verdict-insert', { currentStep: 'commit' }) as RunEntity);
      await data.transaction((manager) => followRun(manager, null, { ...saved }));
      expect((await openOf(data, saved.id))['code-review']).toBe('skipped');
    } finally {
      await db.close();
    }
  });

  it('stores skipped when the visit of a passed code review ends late, and done with a report', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('verdict-late', { currentStep: 'commit' }) as RunEntity);
      await data.getRepository(StepStatEntity).save(visitRow(saved.id, 'code-review', 'failed'));
      const facts = { ...saved, ...at('commit') };
      await data.transaction((manager) =>
        followRun(manager, at('commit'), facts, { step: 'code-review', status: 'failed' }),
      );
      expect((await openOf(data, saved.id))['code-review']).toBe('skipped');
      await document(data, saved.id, 'review_report', '- ok\n');
      await data.query(`DELETE FROM step_stats WHERE finished_at IS NULL`);
      await data.transaction((manager) =>
        followRun(manager, at('commit'), facts, { step: 'code-review', status: 'failed' }),
      );
      expect((await openOf(data, saved.id))['code-review']).toBe('done');
    } finally {
      await db.close();
    }
  });

  it('settles a live code review row of a passed step to skipped with no verdict', async () => {
    const open = await moved('verdict-live', 'code-review', 'commit', {
      seed: async (data, saved) => {
        await data.getRepository(StepStatEntity).save(visitRow(saved.id, 'code-review', 'done'));
        // The row is written while the run is at code review; the run then moves on.
        await data.getRepository(RunEntity).update(saved.id, { currentStep: 'code-review' });
        await data.transaction((manager) => setOpenStatus(manager, saved.id, 'code-review', 'running'));
        await data.getRepository(RunEntity).update(saved.id, { currentStep: 'commit' });
      },
    });
    expect(open['code-review']).toBe('skipped');
  });

  it('keeps the code review row it has when the run moves back before it with no verdict, and removes a waiting one with a verdict', async () => {
    const keep = (word: string) => ({
      seed: async (data: DataSource, saved: RunEntity) => {
        await data.getRepository(StepStatEntity).save({ runId: saved.id, step: 'code-review', status: word });
      },
    });
    for (const word of ['failed', 'waiting', 'skipped']) {
      expect((await moved(`verdict-back-${word}`, 'code-review', 'implement', keep(word)))['code-review']).toBe(word);
    }
    const withVerdict = await moved('verdict-back-report', 'code-review', 'implement', {
      ...keep('waiting'),
      docs: [['review_report', '- ok\n']],
    });
    expect(withVerdict['code-review']).toBeUndefined();
  });

  it('stores no done for a code review a move back left with a visit and no verdict', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('verdict-back-visit', { currentStep: 'implement' }) as RunEntity);
      await data.getRepository(StepStatEntity).save(visitRow(saved.id, 'code-review', 'failed'));
      await data.transaction((manager) => followRun(manager, at('commit'), { ...saved, ...at('implement') }));
      expect(await rowsOf(data, saved.id)).not.toContainEqual({ step: 'code-review', status: 'done', finished: false });
    } finally {
      await db.close();
    }
  });

  it('keeps again for a code review a rebase marked and that has not run since', async () => {
    const open = await moved('verdict-again', 'code-review', 'commit', {
      seed: async (data, saved) => {
        await data
          .getRepository(StepStatEntity)
          .save({ ...visitRow(saved.id, 'code-review', 'failed'), finishedAt: BEFORE });
        await data.getRepository(FlowEntity).save({
          runId: saved.id,
          phases: '["implementation","checks","code-review","ci"]',
          fromStep: 'checks',
          cause: 'rebase',
          createdAt: REBASED,
        });
      },
    });
    expect(open['code-review']).toBe('again');
  });

  it('stores skipped for a run that becomes done at code review with no verdict, and done with a report', async () => {
    for (const [key, docs] of [
      ['verdict-done-none', []],
      ['verdict-done-report', [['review_report', '- ok\n']]],
    ] as const) {
      const { db, data } = await database();
      try {
        const saved = await data
          .getRepository(RunEntity)
          .save(run(key, { status: 'done', currentStep: 'code-review' }) as RunEntity);
        for (const [kind, body] of docs) await document(data, saved.id, kind, body);
        await data.transaction((manager) =>
          followRun(manager, at('code-review'), { ...saved, ...at('code-review', 'done') }),
        );
        expect((await openOf(data, saved.id))['code-review']).toBe(docs.length > 0 ? 'done' : 'skipped');
      } finally {
        await db.close();
      }
    }
  });

  it('keeps the failed code review row of a run that becomes done before code review', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('verdict-done-before', { status: 'done', currentStep: 'implement' }) as RunEntity);
      await data.getRepository(StepStatEntity).save(visitRow(saved.id, 'code-review', 'failed'));
      await data.getRepository(StepStatEntity).save({ runId: saved.id, step: 'code-review', status: 'failed' });
      await data.transaction((manager) =>
        followRun(manager, at('implement'), { ...saved, ...at('implement', 'done') }),
      );
      expect((await openOf(data, saved.id))['code-review']).toBe('failed');
    } finally {
      await db.close();
    }
  });
});
