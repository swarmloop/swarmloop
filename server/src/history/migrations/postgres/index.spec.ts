import { postgresMigrations } from './index';

describe('postgresMigrations', () => {
  it('lists the migrations with strictly increasing numbers, so no two share a number and the order is fixed', () => {
    const numbers = postgresMigrations('unused-root').map((migration) => {
      const match = /(\d{13})$/.exec(migration.name);
      if (!match) throw new Error(`The migration ${migration.name} does not end in a 13-digit number`);
      return Number(match[1]);
    });

    numbers.forEach((number, index) => {
      if (index > 0) expect(number).toBeGreaterThan(numbers[index - 1]);
    });
  });
});
