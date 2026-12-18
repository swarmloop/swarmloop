import 'reflect-metadata';
import { DataSource } from 'typeorm';
import {
  character,
  isJson,
  jsonArrayElements,
  jsonNumber,
  jsonObject,
  jsonText,
  joinedText,
  likeAnyCase,
  minutesBetween,
  textPosition,
} from './sql-dialect';
import { installPostgresTypes } from './postgres-types';
import { rows } from './raw-query';
import { migratedDatabase, type PostgresDatabase } from '../../testing/postgres-database.spec-helpers';

describe('PostgreSQL dialect fragments', () => {
  let database: PostgresDatabase;
  let dataSource: DataSource;
  beforeAll(async () => {
    installPostgresTypes();
    database = await migratedDatabase();
    dataSource = await new DataSource(database.options).initialize();
  });
  afterAll(async () => {
    await dataSource.destroy();
    await database.close();
  });

  async function value(select: string): Promise<unknown> {
    const [row] = await rows(dataSource, `SELECT ${select} AS v`);
    return row.v;
  }

  it('reads a text and a number field of a JSON text', async () => {
    const json = `'{"a":{"b":"x","n":2.5}}'`;
    expect(await value(jsonText(json, 'a.b'))).toBe('x');
    expect(await value(jsonNumber(json, 'a.n'))).toBe(2.5);
  });

  it('checks whether a text is JSON', async () => {
    expect(await value(isJson(`'{"a":1}'`))).toBe(true);
    expect(await value(isJson(`'not json'`))).toBe(false);
  });

  it('lists the elements of a JSON list', async () => {
    const found = await rows(dataSource, `SELECT e.value AS v FROM ${jsonArrayElements(`'[3,1,2]'`, 'e')}`);
    expect(found.map((row) => row.v)).toEqual([3, 1, 2]);
  });

  it('builds an object from pairs', async () => {
    const built = await value(
      jsonObject([
        ['k', `'v'`],
        ['n', '4'],
      ]),
    );
    expect(JSON.parse(built as string)).toEqual({ k: 'v', n: 4 });
  });

  it('finds a text position and builds a character', async () => {
    expect(await value(textPosition(`'hello'`, `'ll'`))).toBe(3);
    expect(await value(textPosition(`'hello'`, `'z'`))).toBe(0);
    expect(await value(character(65))).toBe('A');
  });

  it('joins grouped text with a separator character', async () => {
    const [row] = await rows(
      dataSource,
      `SELECT ${joinedText('t', 10)} AS v FROM (SELECT 'a' AS t UNION ALL SELECT 'b') AS g`,
    );
    expect(row.v).toBe('a\nb');
  });

  it('counts the minutes between two ISO times', async () => {
    const minutes = await value(minutesBetween(`'2026-01-01T10:30:00.000Z'`, `'2026-01-01T10:00:00.000Z'`));
    expect(Math.round(minutes as number)).toBe(30);
  });

  it('matches text without regard to case', async () => {
    expect(await value(likeAnyCase(`'Hello'`, `'hel%'`))).toBe(true);
    expect(await value(likeAnyCase(`'Hello'`, `'x%'`))).toBe(false);
  });
});
