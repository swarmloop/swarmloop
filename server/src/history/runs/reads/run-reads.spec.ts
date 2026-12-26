import { DataSource } from 'typeorm';
import { measureStatements } from '../../../testing/query-count.spec-helpers';
import { repositoryDatabase } from '../../repository.spec-helpers';
import { RunRepository } from '../run.repository';

describe('RunReads.startedByOf', () => {
  it('gives who started each of many runs in one statement, leaves out a run that is gone and reads nothing for no ids', async () => {
    const database = await repositoryDatabase();
    try {
      const runs = database.app.get(RunRepository);
      const ann = await runs.openWaiting('A-1', '/target');
      const bob = await runs.openWaiting('B-1', '/target');
      await runs.change('A-1', (run) => {
        run.startedBy = 'ann';
      });
      const source = database.app.get(DataSource);
      const one = await measureStatements(source, () => runs.startedByOf([ann.id]));
      const many = await measureStatements(source, () => runs.startedByOf([ann.id, bob.id, 9999]));
      expect([...one.result]).toEqual([[ann.id, 'ann']]);
      expect([...many.result].sort(([left], [right]) => left - right)).toEqual([
        [ann.id, 'ann'],
        [bob.id, null],
      ]);
      expect(one.counted).toHaveLength(1);
      expect(many.counted).toHaveLength(1);
      expect((await measureStatements(source, () => runs.startedByOf([]))).counted).toHaveLength(0);
    } finally {
      await database.close();
    }
  });
});
