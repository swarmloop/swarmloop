import { postgresMigrations } from './index';

function migrationNames(): string[] {
  return postgresMigrations('unused-root').map((migration) => migration.name);
}

describe('postgresMigrations', () => {
  it('lists the migrations with strictly increasing numbers, so no two share a number and the order is fixed', () => {
    const numbers = migrationNames().map((name) => {
      const match = /(\d{13})$/.exec(name);
      if (!match) throw new Error(`The migration ${name} does not end in a 13-digit number`);
      return Number(match[1]);
    });

    numbers.forEach((number, index) => {
      if (index > 0) expect(number).toBeGreaterThan(numbers[index - 1]);
    });
  });

  it('lists the run runner migration directly after the flaky repository migration', () => {
    const names = migrationNames();

    expect(names.indexOf('RunRunner1802500000000')).toBeGreaterThan(0);
    expect(names.indexOf('RunRunner1802500000000')).toBe(names.indexOf('FlakyRepository1802400000000') + 1);
  });
});
