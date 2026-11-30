import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { Logger } from '@nestjs/common';
import { TurnMilestone1798700000000, placeTurns, type PlacedMilestone } from './1798700000000-turn-milestone';
import { insert } from './migration-insert.spec-helpers';

const at = (minute: number) => new Date(Date.UTC(2026, 10, 20, 10, minute)).toISOString();

const M1: PlacedMilestone = { id: 11, number: 1, queuedAfterId: null, createdAt: at(0) };
const M2: PlacedMilestone = { id: 12, number: 2, queuedAfterId: 11, createdAt: at(0) };
const turn = (id: number, minute: number, usd = 1) => ({ id, createdAt: at(minute), usd });

describe('placeTurns', () => {
  it('places an older turn after a run milestone of M1 in M1', () => {
    const { placed } = placeTurns([M1], [{ at: at(10), action: 'run milestone', milestone: 'M1' }], [turn(1, 20)]);

    expect(placed.get(1)).toBe(11);
  });

  it('leaves a turn before any recorded action, and one no action places, unplaced, and counts them', () => {
    const actions = [{ at: at(10), action: 'run milestone', milestone: 'M1' }];

    const result = placeTurns([M1], actions, [turn(1, 5, 2.5), turn(2, 20, 1), turn(3, 6, 0.25)]);

    expect([...result.placed]).toEqual([[2, 11]]);
    expect(result.unplacedTurns).toBe(2);
    expect(result.unplacedUsd).toBeCloseTo(2.75);
  });

  it('hands M1 over to the milestone queued behind it at the accept', () => {
    const actions = [
      { at: at(10), action: 'run milestone', milestone: 'M1' },
      { at: at(30), action: 'accept milestone', milestone: 'M1' },
    ];

    const { placed } = placeTurns([M1, M2], actions, [turn(1, 20), turn(2, 40)]);

    expect([...placed]).toEqual([
      [1, 11],
      [2, 12],
    ]);
  });

  it('leaves a turn after the accept of the last milestone unplaced', () => {
    const actions = [
      { at: at(10), action: 'run milestone', milestone: 'M1' },
      { at: at(30), action: 'accept milestone', milestone: 'M1' },
    ];

    const result = placeTurns([M1], actions, [turn(1, 40)]);

    expect(result.placed.size).toBe(0);
    expect(result.unplacedTurns).toBe(1);
  });

  it('starts the lowest-numbered milestone at run backlog when none is active, and ignores a run milestone while one is', () => {
    const actions = [
      { at: at(10), action: 'run backlog' },
      { at: at(15), action: 'run milestone', milestone: 'M2' },
    ];

    const { placed } = placeTurns([M2, M1], actions, [turn(1, 12), turn(2, 20)]);

    expect([...placed]).toEqual([
      [1, 11],
      [2, 11],
    ]);
  });
});

describe('TurnMilestone1798700000000', () => {
  let dataSource: DataSource;

  beforeEach(async () => {
    dataSource = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    await dataSource.query(
      `CREATE TABLE "backlog_milestones" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "backlog_id" integer NOT NULL, "number" integer NOT NULL, "queued_after_id" integer, "created_at" text NOT NULL)`,
    );
    await dataSource.query(
      `CREATE TABLE "backlog_events" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "backlog_id" integer NOT NULL, "kind" text NOT NULL, "facts" text NOT NULL, "created_at" text NOT NULL)`,
    );
    await dataSource.query(
      `CREATE TABLE "backlog_turns" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "backlog_id" integer NOT NULL, "usd" float NOT NULL DEFAULT (0), "created_at" text NOT NULL, "milestone_id" integer)`,
    );
  });

  afterEach(async () => {
    await dataSource.destroy();
    jest.restoreAllMocks();
  });

  it('writes the placed milestone, keeps the others empty, and reports the turns and dollars it left unplaced', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await insert(dataSource, 'backlog_milestones', { backlog_id: 1, number: 1, created_at: at(0) });
    await insert(dataSource, 'backlog_events', {
      backlog_id: 1,
      kind: 'action',
      facts: JSON.stringify({ action: 'run milestone', milestone: 'M1', who: 'ada' }),
      created_at: at(10),
    });
    await insert(dataSource, 'backlog_events', { backlog_id: 1, kind: 'note', facts: '{}', created_at: at(11) });
    await insert(dataSource, 'backlog_turns', { backlog_id: 1, usd: 4, created_at: at(5) });
    await insert(dataSource, 'backlog_turns', { backlog_id: 1, usd: 2, created_at: at(20) });
    await insert(dataSource, 'backlog_turns', { backlog_id: 2, usd: 1.5, created_at: at(20) });

    const runner = dataSource.createQueryRunner();
    try {
      await new TurnMilestone1798700000000().up(runner);
    } finally {
      await runner.release();
    }

    const turns = await dataSource.query('SELECT id, milestone_id FROM backlog_turns ORDER BY id');
    expect(turns).toEqual([
      { id: 1, milestone_id: null },
      { id: 2, milestone_id: 1 },
      { id: 3, milestone_id: null },
    ]);
    expect(log).toHaveBeenCalledWith(
      'Planner turns: 2 older turns, $5.50, left in no milestone because no recorded action places them',
    );
  });
});
