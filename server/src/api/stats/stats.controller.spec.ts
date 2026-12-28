import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { checkInput } from '../../core/input/check-input';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { SLOW_MS } from '../../core/output/phase-times';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { CheckCommandRepository } from '../../history/commands/check-command.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunEntity } from '../../history/entities';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { run } from '../../history/stats/page/page.spec-helpers';
import { StatsPageRepository } from '../../history/stats/page/repository';
import { StatsRepository } from '../../history/stats/stats.repository';
import { meterDatabase } from '../database-meter.spec-helpers';
import { CheckNames } from './page/check-names';
import { StatsPageReport } from './page/report';
import { statsQuery, statsRowsQuery } from './stats.controller';

const HOUR = 60 * 60 * 1000;

/** A clock that moves `step` ms each time it is read, so every timed phase takes that long. */
class TickingClock extends FakeClock {
  constructor(private readonly step: number) {
    super();
  }

  override now(): number {
    this.advance(this.step);
    return super.now();
  }
}

/** A database with `count` runs, one an hour back from its clock, and the page's report as the controller builds it. */
async function fixture(count: number, clock?: FakeClock) {
  const db = await repositoryDatabase();
  const data = db.app.get(DataSource);
  const now = db.app.get(Clock).now();
  await data
    .getRepository(RunEntity)
    .save(
      Array.from({ length: count }, (_, index) =>
        run(`run-${index}`, new Date(now - index * HOUR).toISOString(), { spentUsd: index + 1 }),
      ),
    );
  const report = new StatsPageReport(
    db.app.get(FigureReads),
    db.app.get(StatsPageRepository),
    db.app.get(StatsRepository),
    new CheckNames(db.app.get(CheckCommandRepository), db.app.get(CheckoutRepository), db.app.get(AppConfig)),
    clock ?? db.app.get(Clock),
  );
  return { db, data, report };
}

const ALL = { range: 'all' as const, tz: 0, sort: 'cost' as const, order: 'desc' as const, all: false };

describe('StatsPageReport slow line', () => {
  const reportWith = async (clock: FakeClock) => {
    const { db, report } = await fixture(1, clock);
    try {
      return await report.report({ range: '30d', tz: 0 });
    } finally {
      await db.close();
    }
  };

  it('writes one warn line with the time of each phase when the report takes over the slow limit', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await reportWith(new TickingClock(SLOW_MS));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/^GET \/stats took \d+ ms: stalls \d+ ms, period \d+ ms, quarters \d+ ms/);
    } finally {
      warn.mockRestore();
    }
  });

  it('writes no line when the report is quick', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await reportWith(new FakeClock());
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('StatsPageReport rows', () => {
  it('returns the first ten rows of the sort, and every row when all is asked', async () => {
    const { db, report } = await fixture(12);
    try {
      const page = await report.rows({ ...ALL, range: 'all' });
      expect(page.total).toBe(12);
      expect(page.rows).toHaveLength(10);
      expect(page.rows[0]).toMatchObject({ key: 'run-11', kind: 'run', usd: 12 });

      const every = await report.rows({ ...ALL, range: 'all', all: true });
      expect(every.rows).toHaveLength(12);
    } finally {
      await db.close();
    }
  });

  it('titles each row from its requirements when it has no title, in two statements', async () => {
    const { db, data, report } = await fixture(3);
    try {
      const newest = await data.getRepository(RunEntity).findOneByOrFail({ key: 'run-2' });
      await db.app
        .get(DocumentRepository)
        .putDocument(
          newest,
          'requirements',
          JSON.stringify({ prompt: 'Make the stats page one period\nThe details.' }),
        );
      const meter = meterDatabase(data);
      const read = await meter.measure(() => report.rows(ALL));
      expect(read.statements).toBe(2);
      expect(read.result.rows).toHaveLength(3);
      expect(read.result.rows.every((row) => row.title.length > 0)).toBe(true);
      expect(read.result.rows.find((row) => row.key === 'run-2')?.title).toBe('Make the stats page one period');
      for (const table of [
        'step_stats',
        'loop_events',
        'agent_exchanges',
        'backlog_turns',
        'commands',
        'backlog_messages',
      ]) {
        expect(read.sources.filter((source) => new RegExp(`\\b${table}\\b`).test(source))).toEqual([]);
      }
    } finally {
      await db.close();
    }
  });
});

describe('statsQuery', () => {
  it('reads the 30 days and no offset by default and converts the strings of a query', () => {
    expect(checkInput(statsQuery, {})).toEqual({ range: '30d', tz: 0 });
    expect(checkInput(statsQuery, { range: '7d', tz: '-60' })).toEqual({ range: '7d', tz: -60 });
  });

  it.each([
    [{ range: 'day' }, '"range" must be one of [1d, 7d, 30d, all]'],
    [{ days: '7' }, '"days" is not allowed'],
    [{ tz: '9999' }, '"tz" must be less than or equal to 840'],
    [{ tz: 'abc' }, '"tz" must be a number'],
  ])('refuses %j naming the field', (query, message) => {
    expect(() => checkInput(statsQuery, query)).toThrow(message);
  });
});

describe('statsRowsQuery', () => {
  it('reads the cost sort, descending, first ten rows by default', () => {
    expect(checkInput(statsRowsQuery, {})).toEqual({
      range: '30d',
      tz: 0,
      sort: 'cost',
      order: 'desc',
      all: false,
    });
    expect(
      checkInput(statsRowsQuery, {
        range: 'all',
        tz: '0',
        sort: 'time',
        order: 'asc',
        all: 'true',
        bucket: '2026-11-05',
        unit: 'epics',
      }),
    ).toEqual({ range: 'all', tz: 0, sort: 'time', order: 'asc', all: true, bucket: '2026-11-05', unit: 'epics' });
  });

  it.each([
    [{ sort: 'name' }, '"sort" must be one of'],
    [{ order: 'up' }, '"order" must be one of'],
    [{ bucket: 'Monday' }, '"bucket" with value "Monday" fails to match'],
    [{ bucket: '2026-02-30' }, '"bucket" contains an invalid value'],
    [{ range: '1d', bucket: '24' }, '"bucket" contains an invalid value'],
    [{ range: '1d', bucket: '2026-11-05' }, '"bucket" with value "2026-11-05" fails to match'],
    [{ range: '7d', bucket: '12' }, '"bucket" with value "12" fails to match'],
    [{ unit: 'runs' }, '"unit" must be one of [tasks, epics]'],
    [{ page: '2' }, '"page" is not allowed'],
  ])('refuses %j naming the field', (query, message) => {
    expect(() => checkInput(statsRowsQuery, query)).toThrow(message);
  });

  it('takes an hour for the 1 day range and a day for the others', () => {
    expect(checkInput(statsRowsQuery, { range: '1d', bucket: '12' })).toMatchObject({ bucket: '12' });
    expect(checkInput(statsRowsQuery, { bucket: '2026-11-05' })).toMatchObject({ bucket: '2026-11-05' });
  });
});
