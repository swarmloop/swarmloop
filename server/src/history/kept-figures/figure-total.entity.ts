import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * The totals of one scope: `all`, `backlog:<id>`, `milestone:<id>`, or `items:<backlogId>` for a backlog's tasks with no
 * milestone. Added to by the writer of each figure.
 */
@Entity('figure_totals')
export class FigureTotalEntity {
  @PrimaryColumn({ type: 'text' })
  scope!: string;

  /** The spend of the scope's task runs, the subtasks of each included. */
  @Column({ name: 'task_usd', type: 'double precision', default: 0 })
  taskUsd!: number;

  /** The spend of the backlog planner's turns of the scope. */
  @Column({ name: 'planner_usd', type: 'double precision', default: 0 })
  plannerUsd!: number;

  @Column({ type: 'integer', default: 0 })
  tokens!: number;

  /** The tasks merged: a merged run with no subtasks, or a merged subtask. */
  @Column({ type: 'integer', default: 0 })
  merged!: number;

  /** The spend of the tasks merged. */
  @Column({ name: 'merged_task_usd', type: 'double precision', default: 0 })
  mergedTaskUsd!: number;

  /** The counted top-level runs that failed. */
  @Column({ type: 'integer', default: 0 })
  failed!: number;

  /** The tasks merged with no return of their own. */
  @Column({ name: 'first_try', type: 'integer', default: 0 })
  firstTry!: number;

  @Column({ name: 'active_ms', type: 'integer', default: 0 })
  activeMs!: number;

  @Column({ name: 'requirements_met', type: 'integer', default: 0 })
  requirementsMet!: number;

  @Column({ name: 'requirements_total', type: 'integer', default: 0 })
  requirementsTotal!: number;

  @Column({ name: 'person_messages', type: 'integer', default: 0 })
  personMessages!: number;

  /** The epics merged: counted top-level runs with subtasks. */
  @Column({ name: 'epics_merged', type: 'integer', default: 0 })
  epicsMerged!: number;

  /** The spend of the epics merged, their subtasks' included. */
  @Column({ name: 'epic_usd', type: 'double precision', default: 0 })
  epicUsd!: number;

  /** The subtasks of the epics merged that were not skipped. */
  @Column({ name: 'epic_tasks', type: 'integer', default: 0 })
  epicTasks!: number;

  /** The returns of the epics merged, their subtasks' included. */
  @Column({ name: 'epic_returns', type: 'integer', default: 0 })
  epicReturns!: number;

  /** The spend of the priciest epic merged. */
  @Column({ name: 'priciest_epic_usd', type: 'double precision', default: 0 })
  priciestEpicUsd!: number;

  /** The key of the priciest epic merged. */
  @Column({ name: 'priciest_epic_key', type: 'text', nullable: true })
  priciestEpicKey!: string | null;

  /** The median time of a task merged, in milliseconds, kept for `all` only: null with none. */
  @Column({ name: 'task_median_ms', type: 'double precision', nullable: true })
  taskMedianMs!: number | null;

  /** The median time of an epic merged, in milliseconds, kept for `all` only: null with none. */
  @Column({ name: 'epic_median_ms', type: 'double precision', nullable: true })
  epicMedianMs!: number | null;

  /** The median spend of a task merged, in whole cents, kept for `all` only: null with none. */
  @Column({ name: 'task_median_cents', type: 'double precision', nullable: true })
  taskMedianCents!: number | null;

  /** The median spend of an epic merged, in whole cents, kept for `all` only: null with none. */
  @Column({ name: 'epic_median_cents', type: 'double precision', nullable: true })
  epicMedianCents!: number | null;

  /** The median number of tasks inside an epic merged, kept for `all` only: null with none. */
  @Column({ name: 'epic_median_tasks', type: 'double precision', nullable: true })
  epicMedianTasks!: number | null;

  /**
   * What the units merged of a milestone come to, kept for `milestone:<id>` only and worked out again with the medians:
   * the spend of its epics in micro-dollars, their times above 0 summed and counted, and its merged subtasks of epics
   * by count, spend, time and timed.
   */
  @Column({ name: 'epic_micro', type: 'double precision', default: 0 })
  epicMicro!: number;

  @Column({ name: 'epic_ms', type: 'double precision', default: 0 })
  epicMs!: number;

  @Column({ name: 'epic_timed', type: 'double precision', default: 0 })
  epicTimed!: number;

  @Column({ name: 'subtask_count', type: 'double precision', default: 0 })
  subtaskCount!: number;

  @Column({ name: 'subtask_micro', type: 'double precision', default: 0 })
  subtaskMicro!: number;

  @Column({ name: 'subtask_ms', type: 'double precision', default: 0 })
  subtaskMs!: number;

  @Column({ name: 'subtask_timed', type: 'double precision', default: 0 })
  subtaskTimed!: number;

  /** The epics and the subtasks among the runs of a milestone, as they were when its units were last worked out. */
  @Column({ name: 'shape_epics', type: 'double precision', default: 0 })
  shapeEpics!: number;

  @Column({ name: 'shape_subtasks', type: 'double precision', default: 0 })
  shapeSubtasks!: number;

  /**
   * The backlog tasks that are settled, merged or skipped, kept for `milestone:<id>` (the tasks of that milestone) and
   * `items:<backlogId>` (the tasks of the backlog in no milestone) only, by the one writer that moves a task's status.
   */
  @Column({ name: 'settled_merged', type: 'integer', default: 0 })
  settledMerged!: number;

  @Column({ name: 'settled_skipped', type: 'integer', default: 0 })
  settledSkipped!: number;

  /** The returns of the scope's runs by loop counter. */
  @Column({ type: 'jsonb', default: () => `'{}'` })
  returns!: Record<string, number>;

  /** The returns of the scope's runs by kind: the loop counter, with the checks returns recorded under implement among `checks`. */
  @Column({ type: 'jsonb', default: () => `'{}'` })
  kinds!: Record<string, number>;
}
