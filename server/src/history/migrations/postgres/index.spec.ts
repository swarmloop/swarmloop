import type { QueryRunner } from 'typeorm';
import { postgresMigrations } from './index';

describe('postgresMigrations', () => {
  it('lists the migrations with strictly increasing numbers, so no two share a number and the order is fixed', () => {
    const numbers = postgresMigrations().map((migration) => {
      const match = /(\d{13})$/.exec(migration.name);
      if (!match) throw new Error(`The migration ${migration.name} does not end in a 13-digit number`);
      return Number(match[1]);
    });

    numbers.forEach((number, index) => {
      if (index > 0) expect(number).toBeGreaterThan(numbers[index - 1]);
    });
  });

  it('keeps the name of the move from SQLite, which every install applied, before the drop migrations', async () => {
    const names = postgresMigrations().map((migration) => migration.name);
    const move = names.indexOf('SqliteMove1800600000001');

    expect(move).toBe(1);
    expect(move).toBeLessThan(names.indexOf('DropHttpCalls1800900000000'));
    expect(move).toBeLessThan(names.indexOf('DropBacklogTasksAndRunSplit1801100000000'));

    const Move = postgresMigrations()[move];
    const queryRunner = { query: () => Promise.reject(new Error('no statement is sent')) } as unknown as QueryRunner;
    await expect(new Move().up(queryRunner)).resolves.toBeUndefined();
    await expect(new Move().down(queryRunner)).resolves.toBeUndefined();
  });
});
