import { DataSource } from 'typeorm';
import { EventRepository } from '../../documents/event.repository';
import { RunEntity } from '../../entities';
import { repositoryDatabase } from '../../repository.spec-helpers';
import { ReturnKinds1801400000000 } from './1801400000000-return-kinds';

describe('ReturnKinds1801400000000', () => {
  it('fills each scope with the returns by kind that the writer of a return keeps, and does so again on a second run', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const events = db.app.get(EventRepository);
      const run = (key: string, extra: Partial<RunEntity>) =>
        data.getRepository(RunEntity).save({
          key,
          status: 'running',
          currentStep: 'implement',
          runtime: 'claude',
          codeHost: '',
          createdAt: '2026-11-04T10:00:00.000Z',
          updatedAt: '2026-11-04T10:00:00.000Z',
          ...extra,
        } as Partial<RunEntity>);
      const epic = await run('epic', { backlogId: 1, milestoneId: 10 });
      const child = await run('child', { parentRunId: epic.id });
      const loose = await run('loose', { backlogId: 1, milestoneId: null });
      const bare = await run('bare', {});
      await events.recordLoop(child, 'review', 1, 'review_quality');
      await events.recordLoop(child, 'implement', 1, 'required checks failed');
      await events.recordLoop(child, 'implement', 2, 'something else');
      await events.recordLoop(epic, 'checks', 1, 'lint');
      await events.recordLoop(loose, 'pipeline', 1, 'ci');
      await events.recordLoop(loose, 'merge-watch', 1, 'waiting');
      await events.recordLoop(bare, 'review', 1, 'review_code');
      const kinds = async () =>
        Object.fromEntries(
          (
            await data.query<{ scope: string; kinds: Record<string, number> }[]>(
              'SELECT scope, kinds FROM figure_totals',
            )
          ).map((row) => [row.scope, row.kinds]),
        );
      const written = await kinds();
      await data.query(`UPDATE figure_totals SET kinds = '{}'`);

      for (let round = 0; round < 2; round++) {
        const runner = data.createQueryRunner();
        await new ReturnKinds1801400000000().up(runner);
        await runner.release();
        expect(await kinds()).toEqual(written);
      }
      expect(written['milestone:10']).toEqual({ review: 1, checks: 2, implement: 1 });
      expect(written['items:1']).toEqual({ pipeline: 1 });
      expect(written.all).toEqual({ review: 2, checks: 2, implement: 1, pipeline: 1 });
    } finally {
      await db.close();
    }
  });
});
