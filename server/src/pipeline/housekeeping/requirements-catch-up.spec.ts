import { DataSource } from 'typeorm';
import { Clock } from '../../core/clock';
import { ServerSettingRepository } from '../../history/accounts/server-setting.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { RequirementsCatchUp } from './requirements-catch-up';

const DONE_AT = '2026-11-05T10:07:00.000Z';

async function open() {
  const db = await repositoryDatabase();
  const data = db.app.get(DataSource);
  const runs = db.app.get(RunRepository);
  const documents = db.app.get(DocumentRepository);
  const settings = db.app.get(ServerSettingRepository);
  const catchUp = new RequirementsCatchUp(runs, documents, settings, db.app.get(Clock));
  const merged = (key: string) =>
    data.getRepository(RunEntity).save({
      key,
      status: 'done',
      state: 'done',
      mergeOutcome: JSON.stringify({ merged: {} }),
      doneAt: DONE_AT,
      endedAt: DONE_AT,
      currentStep: 'merge-request',
      runtime: 'claude',
      codeHost: '',
      createdAt: '2026-11-05T00:00:00.000Z',
      updatedAt: DONE_AT,
      backlogId: 4,
    });
  /** The requirements list of three, of which the review marks two met. */
  const review = async (run: RunEntity) => {
    const list = ['R1', 'R2', 'R3'].map((id) => ({ id, text: `requirement ${id}` }));
    const marks = [
      { id: 'R1', status: 'met', note: 'in a.ts' },
      { id: 'R2', status: 'met', note: 'in b.ts' },
      { id: 'R3', status: 'missing', note: 'nowhere' },
    ];
    await documents.putDocument(run, 'requirement_list', JSON.stringify(list));
    await documents.putDocument(
      run,
      'review_requirements_result',
      JSON.stringify({ decision: 'ok', review: 'text', summary: [], requirements: marks }),
    );
  };
  const kept = async (key: string) => (await runs.findRun(key))!;
  const figures = async () => ({
    quarters: await data.query<Record<string, unknown>[]>(
      'SELECT at, merged, requirements_met, requirements_total FROM figure_quarters',
    ),
    totals: await data.query<Record<string, unknown>[]>(
      'SELECT scope, merged, requirements_met, requirements_total FROM figure_totals ORDER BY scope',
    ),
  });
  return { db, settings, catchUp, merged, review, kept, figures };
}

describe('RequirementsCatchUp', () => {
  it('gives a run merged before its requirements, once, and adds only them to its figures', async () => {
    const { db, settings, catchUp, merged, review, kept, figures } = await open();
    try {
      await review(await merged('with-review'));
      await merged('without-review');
      await catchUp.run();
      expect(await kept('with-review')).toMatchObject({ requirementsMet: 2, requirementsTotal: 3 });
      expect(await kept('without-review')).toMatchObject({ requirementsMet: null, requirementsTotal: null });
      expect(await figures()).toEqual({
        quarters: [{ at: '2026-11-05T10:00:00.000Z', merged: 0, requirements_met: 2, requirements_total: 3 }],
        totals: [
          { scope: 'all', merged: 0, requirements_met: 2, requirements_total: 3 },
          { scope: 'backlog:4', merged: 0, requirements_met: 2, requirements_total: 3 },
          { scope: 'items:4', merged: 0, requirements_met: 2, requirements_total: 3 },
        ],
      });
      expect(await settings.get('requirementsCatchUp')).not.toBeNull();
    } finally {
      await db.close();
    }
  });

  it('adds nothing on a second start, also after the setting is cleared', async () => {
    const { db, catchUp, merged, review, figures } = await open();
    try {
      await review(await merged('with-review'));
      await catchUp.run();
      const first = await figures();
      await db.app.get(DataSource).query(`DELETE FROM server_settings WHERE key = 'requirementsCatchUp'`);
      await catchUp.run();
      expect(await figures()).toEqual(first);
    } finally {
      await db.close();
    }
  });
});
