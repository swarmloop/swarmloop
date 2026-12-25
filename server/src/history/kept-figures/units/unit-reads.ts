import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { rows } from '../../database/raw-query';
import { plannedRunSql } from '../../run-state';
import { CENTS, inRangeSql, medianSql, unitValuesSql } from './unit-sql';

/** One kind of unit merged in a range, counted by the database: how many, their spend, and the medians of spend and time. */
export interface UnitMedians {
  count: number;
  /** The spend of all, in dollars, before any rounding. */
  usd: number;
  /** The median spend in whole cents, null with none. */
  medianCents: number | null;
  /** The median time in whole milliseconds of the units that took more than 0, null with none. */
  medianMs: number | null;
}

/** What the tasks and the epics merged in a range come to. */
export interface RangeUnits {
  tasks: UnitMedians & { firstTry: number };
  epics: UnitMedians & { medianTasks: number | null };
}

/** The merged units of one kind of one milestone: how many, their spend in micro-dollars, their time and how many took time. */
export interface MilestoneUnitTotals {
  count: number;
  micro: number;
  ms: number;
  timed: number;
  /** The subtasks of the epics, not skipped; 0 for tasks. */
  inside: number;
}

/** What one milestone's runs come to: the merged epics and subtasks, and the shape of its runs in the range. */
export interface MilestoneRunFigures {
  milestoneId: number;
  epics: MilestoneUnitTotals;
  subtasks: MilestoneUnitTotals;
  /** The epics and the subtasks among its runs of the range: a top-level run with a subtask in the range is an epic. */
  shape: { epics: number; subtasks: number };
}

/** The units of a range that was not counted. */
export const NO_UNITS: RangeUnits = {
  tasks: { count: 0, usd: 0, medianCents: null, medianMs: null, firstTry: 0 },
  epics: { count: 0, usd: 0, medianCents: null, medianMs: null, medianTasks: null },
};

/** The tasks of a backlog that are merged or skipped and outside an active milestone, of one milestone (null: none), counted by status. */
export interface SettledTasks {
  backlogId: number;
  milestoneId: number | null;
  status: 'merged' | 'skipped';
  count: number;
  /** When the earliest of them that had started was created. */
  startedAt: string | null;
  /** When the latest of them that merged was done. */
  mergedAt: string | null;
}

/** The figures of the runs of a range: the units merged, each milestone's, and the settled tasks outside an active milestone. */
export interface RangeRunFigures {
  units: RangeUnits;
  milestones: MilestoneRunFigures[];
  settled: SettledTasks[];
  /** The returns of the runs asked for in `returnsOf`, by key. */
  sentBack: ReadonlyMap<string, number>;
}

/** What a read of the figures works out besides each milestone's. */
interface FigureParts {
  /** The counts and medians of the whole range. */
  whole?: boolean;
  /** The settled tasks. */
  settled?: boolean;
  /** The returns, their subtasks' included, of the runs with these keys. */
  returnsOf?: readonly string[];
  /** Only these milestones' figures, and the settled tasks of these milestones and of these backlogs that are in none. */
  scope?: UnitScope;
}

/** The milestones and the backlogs a read of the figures is kept to. */
export interface UnitScope {
  milestoneIds: readonly number[];
  backlogIds: readonly number[];
}

/** An id no row has: a list with no ids matches nothing. */
const NO_ID = -1;
const idsOf = (ids: readonly number[]): number[] => (ids.length === 0 ? [NO_ID] : [...ids]);

const NO_TOTALS: MilestoneUnitTotals = { count: 0, micro: 0, ms: 0, timed: 0, inside: 0 };

interface UnitRow {
  kind: 'task' | 'epic';
  ofEpic: boolean;
  milestoneId: number;
  count: number;
  micro: number;
  ms: number;
  timed: number;
  inside: number;
}

/** What the database counts of one kind of unit over the whole range. */
interface WholeRow {
  count: number;
  usd: number | null;
  firstTry?: number;
  medianInside?: number | null;
  medianCents: number | null;
  medianMs: number | null;
}

/** The rows of the whole range; none when only the milestones' figures were asked for. */
interface UnitRows {
  task?: WholeRow;
  epic?: WholeRow;
}

const NO_UNIT: WholeRow = { count: 0, usd: null, medianCents: null, medianMs: null };

interface ShapeRow {
  milestoneId: number;
  epics: number;
  subtasks: number;
}

const total = (found: UnitRow): MilestoneUnitTotals => ({
  count: found.count,
  micro: found.micro,
  ms: found.ms,
  timed: found.timed,
  inside: found.inside,
});

/** The tasks that are settled outside an active milestone, by backlog, milestone and status. */
const settledSql = (
  scoped: boolean,
): string => `SELECT run.backlog_id AS "backlogId", run.milestone_id AS "milestoneId", run.task_status AS status,
    COUNT(*) AS count, MIN(run.created_at) FILTER (WHERE NOT ${plannedRunSql('run')}) AS "startedAt",
    MAX(run.done_at) FILTER (WHERE run.task_status = 'merged') AS "mergedAt"
  FROM runs run LEFT JOIN backlog_milestones milestone ON milestone.id = run.milestone_id
  WHERE run.backlog_id IS NOT NULL AND run.task_status IN ('merged', 'skipped')
    AND (milestone.status IS NULL OR milestone.status <> 'active')${
      scoped
        ? ` AND (run.milestone_id IN (:...scopeMilestones) OR (run.milestone_id IS NULL AND run.backlog_id IN (:...scopeBacklogs)))`
        : ''
    }
  GROUP BY run.backlog_id, run.milestone_id, run.task_status`;

/** The spend a run adds to its milestone in the range (`since`): its own, and its subtasks' when it was done in the range. */
const SPEND = `CASE WHEN run.parent_run_id IS NULL THEN run.spent_usd + CASE WHEN top.done_at >= :since THEN run.subtasks_usd ELSE 0 END
       WHEN top.done_at >= :since THEN 0 ELSE run.spent_usd END`;

/** The counts, sums and medians of the tasks and of the epics merged in the whole range: one row of numbers for each kind. */
const WHOLE_RANGE = `jsonb_build_object(
  'task', (SELECT to_jsonb(one) FROM (
    SELECT COUNT(*) AS count, SUM(usd) AS usd, COUNT(*) FILTER (WHERE returns = 0) AS "firstTry",
      ${medianSql('task', CENTS)} AS "medianCents", ${medianSql('task', 'ms', true)} AS "medianMs"
    FROM unit_values WHERE kind = 'task') one),
  'epic', (SELECT to_jsonb(one) FROM (
    SELECT COUNT(*) AS count, SUM(usd) AS usd, ${medianSql('epic', 'inside')} AS "medianInside",
      ${medianSql('epic', CENTS)} AS "medianCents", ${medianSql('epic', 'ms', true)} AS "medianMs"
    FROM unit_values WHERE kind = 'epic') one))`;

/**
 * The figures the database works out over the runs of a range: counts, sums and medians, one row of numbers for each
 * kind of unit and each milestone, never a run's row. A range is found by the indexes on when a run was done and
 * created. It reads no step, loop, turn, event or document row.
 */
@Injectable()
export class UnitReads {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * The units merged in the runs done at `since` or later (all time for null) and the figures of each milestone's runs;
   * `parts` adds the counts and medians of the whole range and the settled tasks.
   */
  async of(since: string | null, parts: FigureParts = {}): Promise<RangeRunFigures> {
    const ranged = since !== null;
    const scoped = parts.scope !== undefined;
    const keys = parts.returnsOf ?? [];
    const part = (wanted: boolean | undefined, sql: string, empty: string): string => (wanted ? sql : empty);
    const [found] = await rows<{ figures: Figures }>(
      this.dataSource,
      `WITH ${unitValuesSql({ ranged, scoped })}, ${inRangeSql(ranged, scoped)}
       SELECT jsonb_build_object(
         'units', ${part(parts.whole, WHOLE_RANGE, "'{}'::jsonb")},
         'milestones', (SELECT COALESCE(jsonb_agg(to_jsonb(one)), '[]') FROM (
           SELECT kind, of_epic AS "ofEpic", milestone_id AS "milestoneId", COUNT(*) AS count,
             SUM(FLOOR(usd * 1000000 + 0.5)) AS micro, SUM(CASE WHEN ms > 0 THEN ms ELSE 0 END) AS ms,
             COUNT(*) FILTER (WHERE ms > 0) AS timed, SUM(inside) AS inside
           FROM unit_values WHERE milestone_id IS NOT NULL GROUP BY kind, of_epic, milestone_id
         ) one),
         'shape', (SELECT COALESCE(jsonb_agg(to_jsonb(one)), '[]') FROM (
           SELECT top.milestone_id AS "milestoneId",
             COUNT(*) FILTER (WHERE run.parent_run_id IS NULL AND EXISTS (
               SELECT 1 FROM runs child JOIN in_range ON in_range.id = child.id WHERE child.parent_run_id = run.id)) AS epics,
             COUNT(*) FILTER (WHERE run.parent_run_id IS NOT NULL) AS subtasks
           FROM in_range JOIN runs run ON run.id = in_range.id JOIN runs top ON top.id = COALESCE(run.parent_run_id, run.id)
           WHERE top.milestone_id IS NOT NULL${scoped ? ' AND top.milestone_id IN (:...scopeMilestones)' : ''} GROUP BY top.milestone_id
         ) one),
         'settled', ${part(parts.settled, `(SELECT COALESCE(jsonb_agg(to_jsonb(one)), '[]') FROM (${settledSql(scoped)}) one)`, "'[]'::jsonb")},
         'sentBack', ${part(keys.length > 0, `(SELECT COALESCE(jsonb_object_agg(asked.key, asked.returns + asked.subtasks_returns), '{}') FROM runs asked WHERE asked.key IN (:...keys))`, "'{}'::jsonb")}
       ) AS figures`,
      {
        since,
        keys,
        scopeMilestones: idsOf(parts.scope?.milestoneIds ?? []),
        scopeBacklogs: idsOf(parts.scope?.backlogIds ?? []),
      },
    );
    return figuresOf(found.figures);
  }

  /**
   * The milestone and the backlog the runs with these keys count in, with their top-level runs: the scope a change of
   * these runs moves. A key with no run is gone and names nothing.
   */
  async scopesOf(keys: readonly string[]): Promise<{ milestoneId: number | null; backlogId: number | null }[]> {
    if (keys.length === 0) return [];
    return rows<{ milestoneId: number | null; backlogId: number | null }>(
      this.dataSource,
      `SELECT DISTINCT top.milestone_id AS "milestoneId", top.backlog_id AS "backlogId"
       FROM runs run JOIN runs top ON top.id = COALESCE(run.parent_run_id, run.id) WHERE run.key IN (:...keys)`,
      { keys },
    );
  }

  /**
   * What each milestone's runs spent in the range: a run's own spend, and its subtasks' when it was done in the range, so
   * a subtask of such a run is not counted twice. A subtask goes to the milestone of its top-level run.
   */
  async spentIn(since: string): Promise<Map<number, number>> {
    const found = await rows<{ milestoneId: number; usd: number }>(
      this.dataSource,
      `WITH ${inRangeSql(true)}
       SELECT top.milestone_id AS "milestoneId", SUM(${SPEND}) AS usd
       FROM in_range JOIN runs run ON run.id = in_range.id JOIN runs top ON top.id = COALESCE(run.parent_run_id, run.id)
       WHERE top.milestone_id IS NOT NULL GROUP BY top.milestone_id`,
      { since },
    );
    return new Map(found.map(({ milestoneId, usd }) => [milestoneId, usd]));
  }
}

interface Figures {
  units: UnitRows;
  milestones: UnitRow[];
  shape: ShapeRow[];
  settled: SettledTasks[];
  sentBack: Record<string, number>;
}

const unitOf = (found: WholeRow): UnitMedians => ({
  count: found.count,
  usd: found.usd ?? 0,
  medianCents: found.medianCents,
  medianMs: found.medianMs,
});

const STATUS_ORDER = { merged: 0, skipped: 1 };

/** The order of a read: by backlog, then milestone (none last), then status. */
export const bySettled = (a: SettledTasks, b: SettledTasks): number =>
  a.backlogId - b.backlogId ||
  (a.milestoneId ?? Infinity) - (b.milestoneId ?? Infinity) ||
  STATUS_ORDER[a.status] - STATUS_ORDER[b.status];

function figuresOf(figures: Figures): RangeRunFigures {
  const { task = NO_UNIT, epic = NO_UNIT } = figures.units;
  const byMilestone = new Map<number, MilestoneRunFigures>();
  const figure = (milestoneId: number): MilestoneRunFigures => {
    const held = byMilestone.get(milestoneId) ?? {
      milestoneId,
      epics: NO_TOTALS,
      subtasks: NO_TOTALS,
      shape: { epics: 0, subtasks: 0 },
    };
    byMilestone.set(milestoneId, held);
    return held;
  };
  for (const row of figures.milestones) {
    const held = figure(row.milestoneId);
    if (row.kind === 'epic') held.epics = total(row);
    else if (row.ofEpic) held.subtasks = total(row);
  }
  for (const row of figures.shape) figure(row.milestoneId).shape = { epics: row.epics, subtasks: row.subtasks };
  return {
    units: {
      tasks: { ...unitOf(task), firstTry: task.firstTry ?? 0 },
      epics: { ...unitOf(epic), medianTasks: epic.medianInside ?? null },
    },
    milestones: [...byMilestone.values()].sort((a, b) => a.milestoneId - b.milestoneId),
    settled: [...figures.settled].sort(bySettled),
    sentBack: new Map(Object.entries(figures.sentBack)),
  };
}
