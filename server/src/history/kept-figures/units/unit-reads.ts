import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { rows } from '../../database/raw-query';
import { plannedRunSql } from '../../run-state';
import { shapeSql } from './unit-sql';

/** The merged units of one kind of one milestone: how many, their spend in micro-dollars, their time and how many took time. */
export interface MilestoneUnitTotals {
  count: number;
  micro: number;
  ms: number;
  timed: number;
  /** The subtasks of the epics, not skipped; 0 for tasks. */
  inside: number;
}

/** The epics and the subtasks among some runs. */
export interface RunShape {
  epics: number;
  subtasks: number;
}

/** What one milestone's runs come to: the merged epics and subtasks, and the shape of its runs in the range. */
export interface MilestoneRunFigures {
  milestoneId: number;
  epics: MilestoneUnitTotals;
  subtasks: MilestoneUnitTotals;
  /** The epics and the subtasks among its runs of the range: a top-level run with a subtask in the range is an epic. */
  shape: RunShape;
}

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

/** The figures a read works out besides the kept totals: the settled tasks, the returns asked for and the shape of the open milestones. */
interface RangeRunFigures {
  settled: SettledTasks[];
  /** The returns of the runs asked for in `returnsOf`, by key. */
  sentBack: ReadonlyMap<string, number>;
  /** The shape of the runs of the milestones asked for in `shapeOf`, by milestone id. */
  shapes: ReadonlyMap<number, RunShape>;
}

/** What a read of the figures works out besides the kept totals. */
interface FigureParts {
  /** The settled tasks. */
  settled?: boolean;
  /** The returns, their subtasks' included, of the runs with these keys. */
  returnsOf?: readonly string[];
  /** The shape of the runs of these milestones, by their index: the milestones whose runs are open. */
  shapeOf?: readonly number[];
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

/**
 * The groups of the tasks that are settled outside an active milestone, by backlog, milestone and status: of a milestone
 * that is not active, or of none. Each group has its count, kept in the totals of its milestone or of its backlog's
 * tasks of no milestone, and its first start and its last merge: one seek each into the index on its backlog,
 * milestone, status and time. No settled task is counted here.
 */
const settledGroupSql = (inMilestone: boolean, scoped: boolean): string => {
  const same = inMilestone ? 'first.milestone_id = g.milestone_id' : 'first.milestone_id IS NULL';
  const seek = (column: string, direction: string, extra: string): string =>
    `(SELECT first.${column} FROM runs first WHERE first.backlog_id = g.backlog_id AND ${same}
        AND first.task_status = g.status AND first.task_status IN ('merged', 'skipped')${extra} ORDER BY first.${column} ${direction} LIMIT 1)`;
  const kept = `CROSS JOIN LATERAL (VALUES ('merged', total.settled_merged), ('skipped', total.settled_skipped)) kept(status, count)`;
  const groups = inMilestone
    ? `SELECT milestone.backlog_id, milestone.id AS milestone_id, kept.status, kept.count
        FROM backlog_milestones milestone JOIN figure_totals total ON total.scope = 'milestone:' || milestone.id ${kept}
        WHERE milestone.status <> 'active' AND kept.count > 0${scoped ? ' AND milestone.id IN (:...scopeMilestones)' : ''}`
    : `SELECT backlog.id AS backlog_id, NULL::integer AS milestone_id, kept.status, kept.count
        FROM backlogs backlog JOIN figure_totals total ON total.scope = 'items:' || backlog.id ${kept}
        WHERE NOT backlog.deleting AND kept.count > 0${scoped ? ' AND backlog.id IN (:...scopeBacklogs)' : ''}`;
  return `SELECT g.backlog_id AS "backlogId", g.milestone_id AS "milestoneId", g.status, g.count,
      ${seek('created_at', 'ASC', ` AND NOT ${plannedRunSql('first')}`)} AS "startedAt",
      CASE WHEN g.status = 'merged' THEN ${seek('done_at', 'DESC', ' AND first.done_at IS NOT NULL')} END AS "mergedAt"
    FROM (${groups}) g`;
};

const settledSql = (scoped: boolean): string =>
  `${settledGroupSql(true, scoped)} UNION ALL ${settledGroupSql(false, scoped)}`;

/**
 * The figures the database works out for the settled tasks, the returns of some runs and the shape of some open
 * milestones, one row of numbers each, never a run's row. The runs are found by their keys and milestones by their
 * indexes. It reads no step, loop, turn, event or document row.
 */
@Injectable()
export class UnitReads {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * The figures `parts` asks for. The counts and medians of the units are not worked out here: they are kept in the
   * totals of `all` and of each milestone, so a read takes them from there.
   */
  async of(parts: FigureParts = {}): Promise<RangeRunFigures> {
    const scoped = parts.scope !== undefined;
    const keys = parts.returnsOf ?? [];
    const shapeOf = parts.shapeOf ?? [];
    const part = (wanted: boolean | undefined, sql: string, empty: string): string => (wanted ? sql : empty);
    const [found] = await rows<{ figures: Figures }>(
      this.dataSource,
      `SELECT jsonb_build_object(
         'openShape', ${part(shapeOf.length > 0, `(SELECT COALESCE(jsonb_agg(to_jsonb(one)), '[]') FROM (SELECT milestone_id AS "milestoneId", epics, subtasks FROM (${shapeSql('shapeMilestones')}) shaped) one)`, "'[]'::jsonb")},
         'settled', ${part(parts.settled, `(SELECT COALESCE(jsonb_agg(to_jsonb(one)), '[]') FROM (${settledSql(scoped)}) one)`, "'[]'::jsonb")},
         'sentBack', ${part(keys.length > 0, `(SELECT COALESCE(jsonb_object_agg(asked.key, asked.returns + asked.subtasks_returns), '{}') FROM runs asked WHERE asked.key IN (:...keys))`, "'{}'::jsonb")}
       ) AS figures`,
      {
        keys,
        scopeMilestones: idsOf(parts.scope?.milestoneIds ?? []),
        scopeBacklogs: idsOf(parts.scope?.backlogIds ?? []),
        shapeMilestones: idsOf(shapeOf),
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
}

interface ShapeRow {
  milestoneId: number;
  epics: number;
  subtasks: number;
}

interface Figures {
  openShape: ShapeRow[];
  settled: SettledTasks[];
  sentBack: Record<string, number>;
}

const STATUS_ORDER = { merged: 0, skipped: 1 };

/** The order of a read: by backlog, then milestone (none last), then status. */
export const bySettled = (a: SettledTasks, b: SettledTasks): number =>
  a.backlogId - b.backlogId ||
  (a.milestoneId ?? Infinity) - (b.milestoneId ?? Infinity) ||
  STATUS_ORDER[a.status] - STATUS_ORDER[b.status];

function figuresOf(figures: Figures): RangeRunFigures {
  return {
    settled: [...figures.settled].sort(bySettled),
    sentBack: new Map(Object.entries(figures.sentBack)),
    shapes: new Map(figures.openShape.map(({ milestoneId, epics, subtasks }) => [milestoneId, { epics, subtasks }])),
  };
}
