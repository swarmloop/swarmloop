import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { EntitySchema } from 'typeorm';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { currentOperations, inOperation, onOperationEnd, type OperationReport } from '../../core/runtime/operation';
import { migratedDatabase, type PostgresDatabase } from '../../testing/postgres-database.spec-helpers';
import { countQueries } from '../../testing/query-count.spec-helpers';
import { GuardedDataSource } from './startup/guarded-data-source';
import { installQueryCount } from './query-count';
import { rows } from './raw-query';

interface Item {
  id: number;
  name: string;
}

const itemTable = new EntitySchema<Item>({
  name: 'Item',
  tableName: 'item',
  columns: { id: { type: Number, primary: true }, name: { type: String } },
});

describe('query count', () => {
  let database: PostgresDatabase;
  let dataSource: GuardedDataSource;
  let clock: FakeClock;
  let reports: OperationReport[];
  let stop: () => void;

  beforeEach(async () => {
    database = await migratedDatabase();
    clock = new FakeClock();
    dataSource = new GuardedDataSource({ ...database.options, entities: [itemTable] }, '/unused', clock);
    await dataSource.initialize();
    await dataSource.query('CREATE TABLE item (id bigint PRIMARY KEY, name text NOT NULL)');
    await dataSource.query("INSERT INTO item (id, name) VALUES (1, 'a'), (2, 'b'), (3, 'c')");
    reports = [];
    stop = onOperationEnd((report) => reports.push(report));
  });

  afterEach(async () => {
    stop();
    jest.restoreAllMocks();
    await dataSource.destroy();
    await database.close();
  });

  it('counts a find, a save in a transaction and a raw rows call, each with its rows', async () => {
    await inOperation({ kind: 'pass', name: 'mixed' }, async () => {
      await dataSource.getRepository(itemTable).find();
      await dataSource.transaction((manager) => manager.getRepository(itemTable).save({ id: 4, name: 'd' }));
      await rows(dataSource, 'SELECT name FROM item WHERE id IN (:...ids)', { ids: [1, 2] });
    });
    const sent = reports[0].statements.map((one) => [one.text.split(' ')[0], one.rows]);
    expect(sent).toEqual([
      ['SELECT', 3],
      ['START', 0],
      ['SELECT', 0],
      ['INSERT', 0],
      ['COMMIT', 0],
      ['SELECT', 2],
    ]);
  });

  it('counts a statement of a nested operation to both, and one outside any operation to none', async () => {
    await dataSource.query('SELECT 1 AS outside');
    await inOperation({ kind: 'request', name: 'GET /outer' }, async () => {
      await inOperation({ kind: 'pass', name: 'inner' }, async () => {
        await dataSource.query('SELECT 2 AS inner');
      });
    });
    const textsOf = (name: string) => reports.find((report) => report.name === name)?.statements.map((one) => one.text);
    expect(textsOf('inner')).toEqual(['SELECT 2 AS inner']);
    expect(textsOf('GET /outer')).toEqual(['SELECT 2 AS inner']);
  });

  it('counts a statement once however many times the counter is installed', async () => {
    installQueryCount(dataSource);
    installQueryCount(dataSource);
    await inOperation({ kind: 'pass', name: 'once' }, async () => {
      await dataSource.query('SELECT 1');
    });
    expect(reports[0].statements).toHaveLength(1);
  });

  it('gives a listener the values of each statement', async () => {
    const heard: { text: string; values: unknown[] }[] = [];
    const untap = installQueryCount(dataSource).tap(({ text, values }) => heard.push({ text, values }));
    try {
      await rows(dataSource, 'SELECT name FROM item WHERE id IN (:...ids)', { ids: [1, 2] });
      await dataSource.query('SELECT 1');
    } finally {
      untap();
    }
    expect(heard).toEqual([
      { text: 'SELECT name FROM item WHERE id IN ($1, $2)', values: [1, 2] },
      { text: 'SELECT 1', values: [] },
    ]);
  });

  it('logs one warning for an operation over its budget, with the texts and none of the values', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    await inOperation({ kind: 'request', name: 'GET /busy' }, async () => {
      await rows(dataSource, 'SELECT name FROM item WHERE name = :name', { name: 'secret-value' });
      for (let index = 0; index < 8; index += 1) {
        await dataSource.query(`SELECT ${index} AS n`);
      }
    });
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain('GET /busy');
    expect(message).toContain('9 queries, limit 8');
    expect(message).toContain('SELECT name FROM item WHERE name = $1');
    expect(message).not.toContain('secret-value');
  });

  describe('a repeated breach', () => {
    const HOUR = 60 * 60 * 1000;

    /** An operation of 9 statements, the first of them a read of `name`. */
    async function busy(operation: string, name = 'secret-value'): Promise<void> {
      await inOperation({ kind: 'request', name: operation }, async () => {
        await rows(dataSource, 'SELECT name FROM item WHERE name = :name', { name });
        for (let index = 0; index < 8; index += 1) {
          await dataSource.query(`SELECT ${index} AS n`);
        }
      });
    }

    it('writes the first breach at once and counts a repeat of the same findings within the hour', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      await busy('GET /busy');
      clock.advance(HOUR - 1);
      await busy('GET /busy', 'other-secret');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).not.toContain('Breaches since');
    });

    it('writes the first repeat after the hour once, with how many breaches happened since the last line', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      await busy('GET /busy');
      await busy('GET /busy');
      clock.advance(HOUR / 2);
      await busy('GET /busy');
      clock.advance(HOUR / 2);
      await busy('GET /busy');
      await busy('GET /busy');
      expect(warn).toHaveBeenCalledTimes(2);
      const message = String(warn.mock.calls[1][0]);
      expect(message).toContain('Breaches since the last line: 3.');
      expect(message).toContain('SELECT name FROM item WHERE name = $1');
      expect(message).not.toContain('secret-value');
    });

    it('writes a breach with other findings at once, as its own line', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      await busy('GET /busy');
      await inOperation({ kind: 'request', name: 'GET /busy' }, async () => {
        for (let index = 0; index < 9; index += 1) {
          await dataSource.query('SELECT 1');
        }
      });
      await busy('GET /other');
      expect(warn).toHaveBeenCalledTimes(3);
      expect(String(warn.mock.calls[1][0])).toContain('same query twice');
    });

    it('is judged by the clock of the pool installed last', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      await busy('GET /busy');
      const later = new FakeClock();
      const second = new GuardedDataSource({ ...database.options, entities: [itemTable] }, '/unused', later);
      await second.initialize();
      try {
        await busy('GET /busy');
        await busy('GET /busy');
        expect(warn).toHaveBeenCalledTimes(2);
      } finally {
        await second.destroy();
      }
    });
  });

  it('logs nothing for an operation inside its budget', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    await inOperation({ kind: 'request', name: 'GET /calm' }, async () => {
      await dataSource.query('SELECT 1');
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('reports the statements and the findings of an over-budget operation that ends while countQueries runs', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const app = { get: () => dataSource } as unknown as INestApplication;
    const counted = await countQueries(app, () =>
      inOperation({ kind: 'request', name: 'GET /busy' }, async () => {
        for (let index = 0; index < 9; index += 1) {
          await dataSource.query(`SELECT ${index} AS n`);
        }
        return 'done';
      }),
    );
    expect(counted).toMatchObject({ result: 'done', statements: 9, rows: 9 });
    expect(counted.sources[0]).toBe('SELECT 0 AS n');
    expect(counted.findings).toEqual([
      { operation: 'GET /busy', findings: [{ rule: 'over budget', count: 9, limit: 8 }] },
    ]);
    expect(currentOperations()).toEqual([]);
  });
});
