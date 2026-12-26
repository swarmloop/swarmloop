import { repositoryDatabase } from '../repository.spec-helpers';
import { FlakyTestRepository } from './flaky-test.repository';

const AT = '2026-12-20T10:00:00.000Z';

function draft(test: string, failedLog: string) {
  return {
    runId: 'run-1',
    project: 'org/web',
    repository: 'web',
    test,
    ref: 'main',
    seed: '',
    failedLog,
    passedLog: 'green',
    createdAt: AT,
  };
}

describe('FlakyTestRepository', () => {
  it('gives the test and the failed log of only the records asked for', async () => {
    const db = await repositoryDatabase();
    try {
      const flaky = db.app.get(FlakyTestRepository);
      await flaky.record(draft('unit', 'red unit'));
      await flaky.record(draft('e2e', 'red e2e'));
      await flaky.record(draft('lint', 'red lint'));
      const [unit, , lint] = (await flaky.failedLogs([1, 2, 3])).map((row) => row.id);
      expect(await flaky.failedLogs([lint, unit])).toEqual([
        { id: unit, test: 'unit', failedLog: 'red unit' },
        { id: lint, test: 'lint', failedLog: 'red lint' },
      ]);
    } finally {
      await db.close();
    }
  });

  it('gives nothing for no record', async () => {
    const db = await repositoryDatabase();
    try {
      expect(await db.app.get(FlakyTestRepository).failedLogs([])).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
