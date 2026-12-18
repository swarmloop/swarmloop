import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { rows, write } from './raw-query';

async function open(): Promise<DataSource> {
  const dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
  await dataSource.initialize();
  await dataSource.query('CREATE TABLE item (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  await dataSource.query("INSERT INTO item (id, name) VALUES (1, 'a'), (2, 'b'), (3, 'c')");
  return dataSource;
}

describe('raw query door', () => {
  let dataSource: DataSource;
  beforeEach(async () => {
    dataSource = await open();
  });
  afterEach(async () => {
    await dataSource.destroy();
  });

  it('reads rows with a named parameter and a parameter used twice', async () => {
    const found = await rows(dataSource, 'SELECT id FROM item WHERE id = :id OR id = :id + 1 ORDER BY id', { id: 1 });
    expect(found).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it('expands a list parameter', async () => {
    const found = await rows(dataSource, 'SELECT name FROM item WHERE id IN (:...ids) ORDER BY id', { ids: [1, 3] });
    expect(found).toEqual([{ name: 'a' }, { name: 'c' }]);
  });

  it('binds a number so the statement text does not hold its value', async () => {
    const sent: string[] = [];
    const queryRunner = dataSource.createQueryRunner();
    const query = queryRunner.query.bind(queryRunner);
    queryRunner.query = ((text: string, ...rest: never[]) => {
      sent.push(text);
      return query(text, ...rest);
    }) as typeof queryRunner.query;
    jest.spyOn(dataSource, 'createQueryRunner').mockReturnValue(queryRunner);
    expect(await rows(dataSource, 'SELECT name FROM item WHERE id > :after ORDER BY id', { after: 1 })).toEqual([
      { name: 'b' },
      { name: 'c' },
    ]);
    expect(sent).toEqual(['SELECT name FROM item WHERE id > ? ORDER BY id']);
  });

  it('reads from a manager inside a transaction and sees its own writes', async () => {
    const seen = await dataSource.transaction(async (manager) => {
      await write(manager, 'INSERT INTO item (id, name) VALUES (:id, :name)', { id: 4, name: 'd' });
      return rows(manager, 'SELECT name FROM item WHERE id = :id', { id: 4 });
    });
    expect(seen).toEqual([{ name: 'd' }]);
  });

  it('gives the affected count of an update and a delete', async () => {
    expect(await write(dataSource, "UPDATE item SET name = 'x' WHERE id IN (:...ids)", { ids: [1, 2] })).toEqual({
      affected: 2,
    });
    expect(await write(dataSource.manager, 'DELETE FROM item WHERE id = :id', { id: 3 })).toEqual({ affected: 1 });
    expect(await write(dataSource, 'DELETE FROM item WHERE id = :id', { id: 99 })).toEqual({ affected: 0 });
  });
});
