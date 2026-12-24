import { readFileSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { SLOW_MS } from '../../core/output/phase-times';
import { CommandEntity, DocumentEntity, RunEntity } from '../../history/entities';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { StatsRepository } from '../../history/stats/stats.repository';
import { checkInput } from '../../core/input/check-input';
import { StatsReport } from './report';
import { statsQuery } from './stats.controller';
import { meterDatabase } from '../database-meter.spec-helpers';
import { rangeStart } from './stats';
import { keepFigures, seedStatsFixture } from './stats-fixture.spec-helpers';

// Characters of string values SQLite returned to one report call over the 500-run fixture (counted with meterDatabase): 11_992_329 for the whole report, rounded up by about half.
const MAX_REPORT_CHARACTERS = 18_000_000;
// Characters of string values SQLite returned to one report call for each run of its range over the fixtures (counted with meterDatabase): at most 21_100, rounded up by about half.
const MAX_RUN_CHARACTERS = 32_000;

async function metered(count?: number) {
  const db = await repositoryDatabase();
  const data = db.app.get(DataSource);
  const meter = meterDatabase(data);
  await seedStatsFixture(data, db.clock.now(), count);
  const controller = new StatsReport(db.app.get(FigureReads), db.app.get(StatsRepository), db.clock);
  return { db, data, meter, controller };
}

type Metered = Awaited<ReturnType<typeof metered>>;

/** The statements that read `table`: it follows a FROM or a JOIN, bare or quoted. */
function statementsReading(sources: string[], table: string): string[] {
  const reads = new RegExp(`\\b(FROM|JOIN)\\s+["\`]?${table}["\`]?\\b`, 'i');
  return sources.filter((source) => reads.test(source));
}

/** The runs created in the last `days` days of the database (every run for 0). */
async function runsInRange({ data, db }: Metered, days: number): Promise<number> {
  const since = rangeStart(db.clock.now(), { days, tzOffset: 0 });
  const [{ count }] = await data.query(
    `SELECT COUNT(*) AS count FROM runs${since === null ? '' : ' WHERE created_at >= $1'}`,
    since === null ? [] : [since],
  );
  return Number(count);
}

/** Reads the reports once, so the ended days are held and the next read counts the statements of a held answer. */
async function warmUp({ controller }: Metered): Promise<void> {
  for (const days of [0, 30]) await controller.report({ days, tz: 0 });
}

async function reports(metered: Metered) {
  const { meter, controller } = metered;
  await warmUp(metered);
  const all = await meter.measure(() => controller.report({ days: 0, tz: 0 }));
  const last30 = await meter.measure(() => controller.report({ days: 30, tz: 0 }));
  return { all, last30 };
}

describe('StatsReport', () => {
  let full: Metered;

  beforeAll(async () => {
    full = await metered();
  }, 60_000);

  afterAll(async () => {
    await full.db.close();
  });

  it('answers the report of 500 runs with the body stored from the code before, statements that do not grow with the runs and a bounded read', async () => {
    const small = await metered(50);
    try {
      const expected = JSON.parse(readFileSync(join(__dirname, 'stats-report.expected.json'), 'utf8'));
      const big = await reports(full);
      const few = await reports(small);

      expect({ all: big.all.result, last30: big.last30.result }).toEqual(expected);
      expect(big.all.statements).toBe(few.all.statements);
      expect(big.last30.statements).toBe(few.last30.statements);
      expect(big.all.characters).toBeLessThan(MAX_REPORT_CHARACTERS);
      expect(big.last30.characters).toBeLessThan(MAX_REPORT_CHARACTERS);
    } finally {
      await small.db.close();
    }
  }, 60_000);

  it('reads the earliest quarter once on the first read of all time, then answers from the held days with that statement fewer', async () => {
    const small = await metered(50);
    try {
      const first = await small.meter.measure(() => small.controller.report({ days: 0, tz: 0 }));
      const held = await small.meter.measure(() => small.controller.report({ days: 0, tz: 0 }));

      const earliest = (sources: string[]) =>
        sources.filter((source) => /^SELECT MIN\(at\) AS at FROM figure_quarters$/.test(source));

      expect(earliest(first.sources)).toHaveLength(1);
      expect(earliest(held.sources)).toEqual([]);
      expect(first.statements).toBe(held.statements + 1);
      expect(held.result).toEqual(first.result);
    } finally {
      await small.db.close();
    }
  }, 60_000);

  it('reads more than the report ceiling when every prompt and requirements body is read whole', async () => {
    const whole = await full.meter.measure(async () => {
      await full.data.query('SELECT prompt FROM runs');
      await full.data.query("SELECT body FROM documents WHERE kind = 'requirements'");
    });

    expect(whole.characters).toBeGreaterThan(MAX_REPORT_CHARACTERS);
  });

  it('counts one statement for one SELECT 1', async () => {
    const one = await full.meter.measure(() => full.data.query('SELECT 1'));

    expect(one.statements).toBe(1);
    expect(one.sources).toEqual(['SELECT 1']);
  });

  it('reads only kept numbers: the quarter rows once, the runs, and no step, loop, call, turn, command or message row', async () => {
    const small = await metered(50);
    try {
      await warmUp(full);
      await warmUp(small);
      for (const days of [30, 0]) {
        const big = await full.meter.measure(() => full.controller.report({ days, tz: 0 }));
        const few = await small.meter.measure(() => small.controller.report({ days, tz: 0 }));
        const [bigRuns, fewRuns] = [await runsInRange(full, days), await runsInRange(small, days)];

        for (const measure of [big, few]) {
          expect(statementsReading(measure.sources, 'figure_quarters')).toHaveLength(2);
          expect(statementsReading(measure.sources, 'runs').length).toBeGreaterThan(0);
          for (const table of [
            'step_stats',
            'loop_events',
            'agent_exchanges',
            'backlog_turns',
            'commands',
            'backlog_messages',
          ]) {
            expect(statementsReading(measure.sources, table)).toEqual([]);
          }
          expect(statementsReading(measure.sources, 'documents').length).toBeLessThanOrEqual(2);
        }
        expect(big.characters).toBeLessThanOrEqual(MAX_RUN_CHARACTERS * bigRuns);
        expect(few.characters).toBeLessThanOrEqual(MAX_RUN_CHARACTERS * fewRuns);
      }

      const before = rangeStart(full.db.clock.now(), { days: 30, tzOffset: 0 });
      const outside: { body: string }[] = await full.data.query(
        'SELECT body FROM documents WHERE run_id IN (SELECT id FROM runs WHERE created_at < $1 AND updated_at < $2)',
        [before, before],
      );
      const read = await full.meter.measure(() => full.controller.report({ days: 30, tz: 0 }));

      expect(outside.length).toBeGreaterThan(0);
      expect(read.strings.filter((value) => outside.some(({ body }) => body === value))).toEqual([]);
    } finally {
      await small.db.close();
    }
  }, 60_000);

  describe('slow line', () => {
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

    const reportWith = (clock: FakeClock) =>
      new StatsReport(full.db.app.get(FigureReads), full.db.app.get(StatsRepository), clock).report({
        days: 0,
        tz: 0,
      });

    it('writes one warn line with the time of each phase when the report takes over the slow limit', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        await reportWith(new TickingClock(SLOW_MS));
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(
          /^GET \/stats took \d+ ms: quarters \d+ ms, runs \d+ ms, stalls \d+ ms, documents \d+ ms, build \d+ ms$/,
        );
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

  it('counts a person message in the range on a run created before it once', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const day = 24 * 60 * 60 * 1000;
      const created = new Date(db.clock.now() - 40 * day).toISOString();
      const at = new Date(db.clock.now() - day).toISOString();
      const run = await data.getRepository(RunEntity).save({
        key: 'old',
        status: 'running',
        currentStep: 'plan',
        runtime: 'claude',
        codeHost: '',
        createdAt: created,
        updatedAt: created,
      });
      const command = (id: string, type: string): Partial<CommandEntity> => ({
        id,
        runId: run.id,
        type,
        payload: '{}',
        actor: 'ada',
        state: 'done',
        createdAt: at,
        updatedAt: at,
      });
      await data.getRepository(CommandEntity).save([command('chat-1', 'plan-chat'), command('answer-1', 'answer')]);
      const entry = (key: string) => ({ key, role: 'person', author: 'ada', text: 'hi', at, state: 'taken' });
      await data.getRepository(DocumentEntity).save({
        runId: run.id,
        stepStatId: 0,
        kind: 'plan_chat',
        attempt: 1,
        body: JSON.stringify({ entries: [entry('message-chat-1'), entry('message-answer-1')], revisions: [] }),
        path: 'p',
        createdAt: at,
      });
      await keepFigures(data);
      const controller = new StatsReport(db.app.get(FigureReads), db.app.get(StatsRepository), db.clock);

      expect((await controller.report({ days: 30, tz: 0 })).totals.personMessages).toBe(2);
    } finally {
      await db.close();
    }
  });
});

describe('statsQuery', () => {
  it('reads 30 days and no offset by default and converts the strings of a query', () => {
    expect(checkInput(statsQuery, {})).toEqual({ days: 30, tz: 0 });
    expect(checkInput(statsQuery, { days: '7', tz: '-60' })).toEqual({ days: 7, tz: -60 });
  });

  it.each([
    [{ days: '7.5' }, '"days" must be an integer'],
    [{ days: '-1' }, '"days" must be greater than or equal to 0'],
    [{ days: '3651' }, '"days" must be less than or equal to 3650'],
    [{ days: ['1', '2'] }, '"days" must be a number'],
    [{ tz: '9999' }, '"tz" must be less than or equal to 840'],
    [{ tz: 'abc' }, '"tz" must be a number'],
    [{ range: 'day' }, '"range" is not allowed'],
  ])('refuses %j naming the field', (query, message) => {
    expect(() => checkInput(statsQuery, query)).toThrow(message);
  });
});
