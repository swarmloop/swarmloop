import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { Logger } from '@nestjs/common';
import {
  TurnMilestoneChain1798900000000,
  placeTurnsByChain,
  type ChainAction,
  type ChainMilestone,
} from './1798900000000-turn-milestone-chain';
import { insert } from './migration-insert.spec-helpers';

const at = (minute: number) => new Date(Date.UTC(2026, 10, 20, 10, minute)).toISOString();

const milestone = (number: number, minute = 0): ChainMilestone => ({
  id: 10 + number,
  number,
  createdAt: at(minute),
});
const M1 = milestone(1);
const M2 = milestone(2);
const M3 = milestone(3);
const turn = (id: number, minute: number, usd = 1) => ({ id, createdAt: at(minute), usd });
const run = (minute: number, name: string): ChainAction => ({
  at: at(minute),
  action: 'run milestone',
  milestone: name,
});
const accept = (minute: number, name: string): ChainAction => ({
  at: at(minute),
  action: 'accept milestone',
  milestone: name,
});
const runBacklog = (minute: number): ChainAction => ({ at: at(minute), action: 'run backlog' });
const move = (minute: number, name: string, after?: string): ChainAction => ({
  at: at(minute),
  action: 'move milestone',
  milestone: name,
  ...(after === undefined ? {} : { after }),
});
const placedIds = (result: ReturnType<typeof placeTurnsByChain>) => [...result.placed];

describe('placeTurnsByChain', () => {
  it('queues a run milestone behind the active one and gives a turn after the accept to the queued one', () => {
    const actions = [run(10, 'M1'), run(15, 'M2'), accept(30, 'M1')];

    const result = placeTurnsByChain([M1, M2], actions, [turn(1, 20), turn(2, 40)]);

    expect(placedIds(result)).toEqual([
      [1, 11],
      [2, 12],
    ]);
  });

  it('queues the proposed milestones in number order at run backlog and hands over at each accept', () => {
    const actions = [run(10, 'M1'), runBacklog(15), accept(30, 'M1'), accept(50, 'M2')];

    const result = placeTurnsByChain([M3, M2, M1], actions, [turn(1, 20), turn(2, 40), turn(3, 60)]);

    expect(placedIds(result)).toEqual([
      [1, 11],
      [2, 12],
      [3, 13],
    ]);
  });

  it('starts the first proposed milestone at run backlog when none is active', () => {
    const result = placeTurnsByChain([M1, M2], [runBacklog(10), accept(30, 'M1')], [turn(1, 20), turn(2, 40)]);

    expect(placedIds(result)).toEqual([
      [1, 11],
      [2, 12],
    ]);
  });

  it('puts a milestone moved after the active one ahead of the others in the chain', () => {
    const actions = [run(10, 'M1'), runBacklog(15), move(20, 'M3', 'M1'), accept(30, 'M1')];

    const result = placeTurnsByChain([M1, M2, M3], actions, [turn(1, 40)]);

    expect(placedIds(result)).toEqual([[1, 13]]);
  });

  it('puts a milestone moved to first ahead of the others', () => {
    const actions = [run(10, 'M1'), runBacklog(15), move(20, 'M3', 'first'), accept(30, 'M1')];

    expect(placedIds(placeTurnsByChain([M1, M2, M3], actions, [turn(1, 40)]))).toEqual([[1, 13]]);
  });

  it('runs a proposed milestone moved ahead at run backlog first', () => {
    const actions = [move(5, 'M2', 'first'), runBacklog(10)];

    expect(placedIds(placeTurnsByChain([M1, M2], actions, [turn(1, 20)]))).toEqual([[1, 12]]);
  });

  it('does not queue a milestone created after run backlog', () => {
    const late = milestone(3, 20);
    const actions = [run(10, 'M1'), runBacklog(15), accept(30, 'M1'), accept(50, 'M2')];

    const result = placeTurnsByChain([M1, M2, late], actions, [turn(1, 60)]);

    expect(result.placed.size).toBe(0);
    expect(result.unplacedTurns).toBe(1);
  });

  it('skips a move without a place, one naming an unknown milestone and one of the active milestone', () => {
    const actions = [
      run(10, 'M1'),
      runBacklog(15),
      move(20, 'M3'),
      move(21, 'M3', 'M9'),
      move(22, 'M1', 'first'),
      accept(30, 'M1'),
    ];

    expect(placedIds(placeTurnsByChain([M1, M2, M3], actions, [turn(1, 40)]))).toEqual([[1, 12]]);
  });

  it('ignores an accept of a milestone that is not the active one', () => {
    const actions = [run(10, 'M1'), run(15, 'M2'), accept(30, 'M2')];

    expect(placedIds(placeTurnsByChain([M1, M2], actions, [turn(1, 40)]))).toEqual([[1, 11]]);
  });

  it('leaves a turn no recorded action places unplaced, and counts it', () => {
    const actions = [run(10, 'M1'), accept(30, 'M1')];

    const result = placeTurnsByChain([M1], actions, [turn(1, 5, 2.5), turn(2, 20, 1), turn(3, 40, 0.25)]);

    expect(placedIds(result)).toEqual([[2, 11]]);
    expect(result.unplacedTurns).toBe(2);
    expect(result.unplacedUsd).toBeCloseTo(2.75);
  });
});

describe('TurnMilestoneChain1798900000000', () => {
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

  async function migrate(): Promise<void> {
    const runner = dataSource.createQueryRunner();
    try {
      await new TurnMilestoneChain1798900000000().up(runner);
    } finally {
      await runner.release();
    }
  }

  const action = (minute: number, facts: Record<string, string>) =>
    insert(dataSource, 'backlog_events', {
      backlog_id: 1,
      kind: 'action',
      facts: JSON.stringify(facts),
      created_at: at(minute),
    });

  it('places the turns after an accept, keeps placed ones, reports the unplaced ones and changes nothing on a second run', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    // Accept cleared the queue links, as it does on a real database.
    await insert(dataSource, 'backlog_milestones', { backlog_id: 1, number: 1, created_at: at(0) });
    await insert(dataSource, 'backlog_milestones', { backlog_id: 1, number: 2, created_at: at(0) });
    await action(10, { action: 'run milestone', milestone: 'M1' });
    await action(15, { action: 'run milestone', milestone: 'M2' });
    await action(30, { action: 'accept milestone', milestone: 'M1' });
    await insert(dataSource, 'backlog_turns', { backlog_id: 1, usd: 4, created_at: at(5) });
    await insert(dataSource, 'backlog_turns', { backlog_id: 1, usd: 2, created_at: at(20) });
    await insert(dataSource, 'backlog_turns', { backlog_id: 1, usd: 3, created_at: at(40) });
    await insert(dataSource, 'backlog_turns', { backlog_id: 1, usd: 1, created_at: at(40), milestone_id: 1 });
    await insert(dataSource, 'backlog_turns', { backlog_id: 2, usd: 1.5, created_at: at(20) });

    await migrate();

    const read = () => dataSource.query('SELECT id, milestone_id FROM backlog_turns ORDER BY id');
    const placed = [
      { id: 1, milestone_id: null },
      { id: 2, milestone_id: 1 },
      { id: 3, milestone_id: 2 },
      { id: 4, milestone_id: 1 },
      { id: 5, milestone_id: null },
    ];
    expect(await read()).toEqual(placed);
    expect(log).toHaveBeenLastCalledWith(
      'Planner turns: 2 older turns, $5.50, still in no milestone because no recorded action places them',
    );

    await migrate();

    expect(await read()).toEqual(placed);
  });
});
