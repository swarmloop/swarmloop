import type {
  OverviewBlock,
  OverviewRange,
  OverviewScope,
  OverviewUnits,
  OverviewView,
  RunsView,
} from '../../../contract/api';
import type { MilestoneStatus } from '../../../contract/backlog/backlog';
import { statusOf } from '../../../history/backlog/task-rows';
import { activeMilestonesOf, type StatsTaskRow } from '../../../history/stats/milestone-tasks';
import type { FamilyRows } from '../../../history/stats/stats.repository';
import type { StatsTurnRow, TurnFloor } from '../../../history/stats/turns';
import { localDay } from '../../done-lately/local-day';
import { bucketsOf } from '../../stats/counting';
import { round } from '../../stats/groups';
import { rangeStart } from '../../stats/stats';
import { blockOf } from '../milestones/block';
import { MilestoneSums } from '../milestones/milestone-sums';
import { timeOf } from '../milestones/milestone-time';
import { runningNow } from '../progress/running-now';
import type { BacklogFactsRead } from '../scopes/backlog-facts';
import { scopesOf } from '../scopes/scopes';
import { whereWeAre } from '../progress/where-we-are';
import { factsOf, type AllTimeFacts } from '../period/facts';
import { periodOf, RANGE_DAYS, windowOf } from '../period/period';
import { sourcesOf } from '../period/sources';
import type { UnitValues } from '../period/units';
import {
  contributionOf,
  MICRO,
  turnContributionOf,
  type FamilyContribution,
  type FamilyReading,
  type FigureQuery,
  type MicroBucket,
  type TurnContribution,
} from './family-figures';
import { SortedValues } from './sorted-values';

/** What one full read gives: the family rows, the first run, the planner turns and the tasks of the milestones. */
export type FiguresReading = FamilyRows & { firstRunAt: string | null; turns: StatsTurnRow[]; tasks: StatsTaskRow[] };

const cents = (usd: number): number => Math.round(usd * 100);

/** The rows of each family, by its top-level run; a step or loop of a run the rows do not list is a family of its own. */
function groupFamilies(rows: FamilyReading): Map<number, FamilyReading> {
  const topOf = new Map(rows.runs.map((run) => [run.id, run.parentRunId ?? run.id]));
  const families = new Map<number, FamilyReading>();
  const of = (runId: number): FamilyReading => {
    const id = topOf.get(runId) ?? runId;
    const family = families.get(id) ?? { runs: [], doneRuns: [], steps: [], loops: [] };
    families.set(id, family);
    return family;
  };
  for (const run of rows.runs) of(run.id).runs.push(run);
  for (const run of rows.doneRuns) of(run.id).doneRuns.push(run);
  for (const step of rows.steps) of(step.runId).steps.push(step);
  for (const loop of rows.loops) of(loop.runId).loops.push(loop);
  return families;
}

/** The sorted values of the tasks and epics merged, moved in and out by each family's values. */
class KeptUnits {
  private readonly taskCents = new SortedValues();
  private readonly taskMs = new SortedValues();
  private readonly epicCents = new SortedValues();
  private readonly epicTasks = new SortedValues();
  private readonly epicMs = new SortedValues();
  private taskMicro = 0;
  private epicMicro = 0;

  move({ tasks, epics }: UnitValues, adding: boolean): void {
    const sign = adding ? 1 : -1;
    const put = (list: SortedValues, value: number): void => (adding ? list.add(value) : list.remove(value));
    for (const { usd, workMs } of tasks) {
      put(this.taskCents, cents(usd));
      if (workMs > 0) put(this.taskMs, workMs);
      this.taskMicro += sign * Math.round(usd * MICRO);
    }
    for (const { usd, tasksInside, epicMs } of epics) {
      put(this.epicCents, cents(usd));
      put(this.epicTasks, tasksInside);
      if (epicMs > 0) put(this.epicMs, epicMs);
      this.epicMicro += sign * Math.round(usd * MICRO);
    }
  }

  units(): OverviewUnits {
    const average = (micro: number, count: number): number => (count === 0 ? 0 : round(micro / count / MICRO));
    return {
      tasks: {
        count: this.taskCents.size,
        averageUsd: average(this.taskMicro, this.taskCents.size),
        medianUsd: (this.taskCents.median() ?? 0) / 100,
        medianMs: this.taskMs.median() ?? 0,
      },
      epics: {
        count: this.epicCents.size,
        medianTasks: this.epicTasks.median() ?? 0,
        averageUsd: average(this.epicMicro, this.epicCents.size),
        medianUsd: (this.epicCents.median() ?? 0) / 100,
        medianMs: this.epicMs.median() ?? 0,
      },
    };
  }
}

/**
 * The Overview's figures for one query, kept so a change moves them by its difference: each family's and each planner
 * turn's contribution is taken out and put back in, and no pass over the families, the rows or the turns is made.
 * Money is whole micro-dollars; the medians come from sorted values.
 */
export class OverviewFigures {
  private readonly families = new Map<number, FamilyContribution>();
  private readonly familyOfRun = new Map<number, number>();
  private readonly familyOfKey = new Map<string, number>();
  private readonly turns = new Map<number, TurnContribution>();
  private readonly openTurns = new Set<number>();
  private readonly turnDays = new Map<string, { count: number; at: string }>();
  private readonly turnUsd = new Map<number, number>();
  private readonly buckets = new Map<string, MicroBucket>();
  private readonly money = { reviewers: 0, planning: 0, code: 0, backlogPlanner: 0 };
  private readonly reasons = new Map<string, number>();
  private readonly firstTry = { merged: 0, firstTry: 0 };
  private readonly kept = new KeptUnits();
  private readonly milestones = new MilestoneSums();
  private tasks: StatsTaskRow[] = [];
  lastTurnId = 0;

  private constructor(
    private readonly query: FigureQuery,
    private readonly firstRunAt: string | null,
  ) {}

  /** The figures counted at once from one full reading; `floor` is where the turns are followed from afterwards. */
  static count(
    reading: FiguresReading,
    durations: ReadonlyMap<number, number>,
    query: { range: OverviewRange; tzOffset: number },
    now: number,
    floor: TurnFloor = { lastId: 0, openIds: [] },
  ): OverviewFigures {
    const { range, tzOffset } = query;
    const since = rangeStart(now, { days: RANGE_DAYS[range], tzOffset });
    const figures = new OverviewFigures({ range, tzOffset, since, to: localDay(now, tzOffset) }, reading.firstRunAt);
    figures.lastTurnId = floor.lastId;
    for (const id of floor.openIds) figures.openTurns.add(id);
    figures.moveFamilies(reading, durations, []);
    // The reading holds the turns the range counts: each is counted as it is, whatever its time.
    for (const turn of reading.turns) {
      figures.countTurn(turn);
      figures.followTurn(turn);
    }
    figures.setTasks(reading.tasks);
    return figures;
  }

  /** The local day the figures were counted on. */
  get day(): string {
    return this.query.to;
  }

  /**
   * The planner turns `changedTurns` must give again: those still running may end, those that began before the range
   * too, which a fresh read leaves out until they change.
   */
  get openTurnIds(): number[] {
    return [...this.openTurns];
  }

  /**
   * Puts the families in `rows` in place of what was kept of them. A kept family that holds one of the asked run keys and
   * is not in `rows` is gone, and so is its contribution.
   */
  moveFamilies(rows: FamilyReading, durations: ReadonlyMap<number, number>, askedKeys: string[]): void {
    const next = groupFamilies(rows);
    const affected = new Set<number>();
    for (const [id, family] of next) {
      affected.add(id);
      const runIds = [...family.runs.map((run) => run.id), ...family.steps.map((step) => step.runId)];
      for (const runId of [...runIds, ...family.loops.map((loop) => loop.runId)]) {
        const found = this.familyOfRun.get(runId);
        if (found !== undefined) affected.add(found);
      }
    }
    for (const key of askedKeys) {
      const found = this.familyOfKey.get(key);
      if (found !== undefined) affected.add(found);
    }
    for (const id of affected) this.removeFamily(id);
    for (const [id, family] of next) this.addFamily(id, contributionOf(family, durations, this.query));
  }

  /**
   * Puts these turns in place of the turns kept under the same ids. A turn that the range does not reach (it ended before
   * the range's start) and that is not kept is as a fresh read leaves it: counted in no figure, though it is followed while
   * it runs, so it counts from the moment it ends inside the range.
   */
  moveTurns(turns: StatsTurnRow[]): void {
    for (const turn of turns) {
      if (this.turns.has(turn.id) || this.reaches(turn)) this.countTurn(turn);
      this.followTurn(turn);
    }
  }

  /** Whether a fresh read of the range selects a turn that ended at this time: the rule of `statsTurns`. */
  private reaches({ finishedAt }: StatsTurnRow): boolean {
    return this.query.since === null || finishedAt >= this.query.since;
  }

  /** Puts the turn's contribution, by the one counting rule, in place of the one kept under its id. */
  private countTurn(turn: StatsTurnRow): void {
    const old = this.turns.get(turn.id);
    if (old) this.moveTurn(old, -1);
    const next = turnContributionOf(turn, this.query);
    this.turns.set(turn.id, next);
    this.moveTurn(next, 1);
  }

  /** Notes the turn's id, and that `changedTurns` must give it again while it runs. */
  private followTurn(turn: StatsTurnRow): void {
    if (turn.open) this.openTurns.add(turn.id);
    else this.openTurns.delete(turn.id);
    this.lastTurnId = Math.max(this.lastTurnId, turn.id);
  }

  setTasks(tasks: StatsTaskRow[]): void {
    this.tasks = tasks;
  }

  /**
   * The block of each of `milestones` by id, for `now`: a milestone with no task rows gets a zero one. `leftMsOf` is the
   * one milestone estimate of an active milestone; `repositoriesOf` the repository count of a backlog by its name.
   */
  blocksByMilestone(
    now: number,
    reads: {
      milestones: readonly { id: number; status: MilestoneStatus; backlogName: string }[];
      leftMsOf: (milestoneId: number) => number | null;
      repositoriesOf: (backlog: string) => number;
    },
  ): Map<number, OverviewBlock> {
    const rowsOf = new Map<number, StatsTaskRow[]>();
    for (const row of this.tasks) rowsOf.set(row.milestoneId, [...(rowsOf.get(row.milestoneId) ?? []), row]);
    return new Map(
      reads.milestones.map(({ id, status, backlogName }) => {
        const rows = rowsOf.get(id) ?? [];
        const time = timeOf({ rows, status, now, leftMs: status === 'active' ? reads.leftMsOf(id) : null });
        return [
          id,
          blockOf({
            milestoneId: id,
            statuses: rows.map(({ taskState }) => statusOf(taskState)),
            sum: this.milestones.of(id),
            time,
            turnUsd: this.turnUsd,
            repositories: reads.repositoriesOf(backlogName),
          }),
        ];
      }),
    );
  }

  /** The returns kept for the family of a run: its sent-back count; 0 for a run the figures do not keep. */
  sentBackOf(runKey: string): number {
    const id = this.familyOfKey.get(runKey);
    const kinds = id === undefined ? undefined : this.families.get(id)?.kinds;
    return kinds ? kinds.review + kinds.checks + kinds.pipeline : 0;
  }

  /** The Overview's answer for `now`: the same one a fresh count of the kept rows gives. */
  answer(view: RunsView, allTime: AllTimeFacts, facts: BacklogFactsRead, now: number): OverviewView {
    const { range, tzOffset } = this.query;
    const instants = [...this.turnDays.values()].map(({ at }) => ({ usd: 0, finishedAt: at }));
    const window = windowOf({ firstRunAt: this.firstRunAt, turns: instants }, range, now, tzOffset);
    const empty = { steps: [], turns: [], doneRuns: [], loops: [] };
    const counted = bucketsOf(empty, window).map(({ key }) => {
      const kept = this.buckets.get(key);
      return { key, usd: (kept?.usd ?? 0) / MICRO, returns: kept?.returns ?? 0, merged: kept?.merged ?? 0 };
    });
    const { reviewers, planning, code, backlogPlanner } = this.money;
    return {
      range,
      running: runningNow(view.runs),
      milestones: whereWeAre(
        activeMilestonesOf(this.tasks),
        new Map(view.runs.map((run) => [run.key, run])),
        this.turnUsd,
      ),
      period: periodOf(counted, window, now),
      units: this.kept.units(),
      returns: sourcesOf([...this.reasons].map(([name, returns]) => ({ name, returns }))),
      money: {
        reviewers: reviewers / MICRO,
        code: code / MICRO,
        planning: planning / MICRO,
        backlogPlanner: backlogPlanner / MICRO,
      },
      facts: factsOf(this.firstTry, allTime),
      scopes: this.scopesOf(view, facts, now),
    };
  }

  /** The scopes of the answer: the milestones' blocks from the kept sums, the one estimate from the facts. */
  private scopesOf(view: RunsView, facts: BacklogFactsRead, now: number): OverviewScope[] {
    const repositories = new Map(facts.backlogs.map(({ name, repositories: list }) => [name, list.length]));
    const blocks = this.blocksByMilestone(now, {
      milestones: facts.milestones,
      leftMsOf: (id) => facts.leftMs.get(id) ?? null,
      repositoriesOf: (name) => repositories.get(name) ?? 0,
    });
    return scopesOf({ facts, view, blocks, rows: this.tasks, now, sentBackOf: (key) => this.sentBackOf(key) });
  }

  private removeFamily(id: number): void {
    const old = this.families.get(id);
    if (!old) return;
    this.families.delete(id);
    old.runIds.forEach((runId) => this.familyOfRun.delete(runId));
    old.keys.forEach((key) => this.familyOfKey.delete(key));
    this.moveFamily(old, -1);
  }

  private addFamily(id: number, contribution: FamilyContribution): void {
    this.families.set(id, contribution);
    contribution.runIds.forEach((runId) => this.familyOfRun.set(runId, id));
    contribution.keys.forEach((key) => this.familyOfKey.set(key, id));
    this.moveFamily(contribution, 1);
  }

  private moveFamily(family: FamilyContribution, sign: 1 | -1): void {
    this.moveTotals(family, sign);
    for (const [name, returns] of family.reasons) this.moveCount(this.reasons, name, sign * returns);
    this.firstTry.merged += sign * family.firstTry.merged;
    this.firstTry.firstTry += sign * family.firstTry.firstTry;
    this.kept.move(family.units, sign === 1);
    this.milestones.move(family, sign);
  }

  private moveTurn(turn: TurnContribution, sign: 1 | -1): void {
    this.moveTotals(turn, sign);
    if (turn.milestoneId !== null) this.moveCount(this.turnUsd, turn.milestoneId, (sign * turn.usd) / MICRO);
    const day = localDay(turn.finishedAt, this.query.tzOffset);
    const kept = this.turnDays.get(day) ?? { count: 0, at: turn.finishedAt };
    kept.count += sign;
    if (kept.count > 0) this.turnDays.set(day, kept);
    else this.turnDays.delete(day);
  }

  private moveTotals({ buckets, groups }: Pick<FamilyContribution, 'buckets' | 'groups'>, sign: 1 | -1): void {
    for (const [key, part] of buckets) {
      const kept = this.buckets.get(key) ?? { usd: 0, returns: 0, merged: 0 };
      kept.usd += sign * part.usd;
      kept.returns += sign * part.returns;
      kept.merged += sign * part.merged;
      if (kept.usd === 0 && kept.returns === 0 && kept.merged === 0) this.buckets.delete(key);
      else this.buckets.set(key, kept);
    }
    for (const group of Object.keys(groups) as (keyof typeof groups)[]) this.money[group] += sign * groups[group];
  }

  /** Adds `by` under `name`; a name that reaches 0 is dropped, so the kept maps hold only what is counted. */
  private moveCount<K>(counts: Map<K, number>, name: K, by: number): void {
    const next = Math.round(((counts.get(name) ?? 0) + by) * MICRO) / MICRO;
    if (next === 0) counts.delete(name);
    else counts.set(name, next);
  }
}
