import { REASON } from '../../contract/states/run-state';
import { STEP_PLACE_WAITS, WAITS } from '../../contract/states/waits';
import type { EntityManager } from 'typeorm';
import { isJson, jsonObject, jsonText, likeAnyCase } from '../database/sql-dialect';
import { RunEntity } from './run.entity';

/** The SQL condition of a raw read over the run table `alias` that holds for a planned run: a backlog task that has not started. */
export function plannedRunSql(alias: string): string {
  const notStarted = likeAnyCase(`${alias}.state_reason`, `'%"code":"${REASON.notStarted}"%'`);
  return `(${alias}.state = 'waiting' AND ${notStarted})`;
}

/** The select column `planned` of a raw read over the run table `alias`: 1 for a planned run, else 0. */
export function plannedColumn(alias: string): string {
  return `CASE WHEN ${plannedRunSql(alias)} THEN 1 ELSE 0 END AS planned`;
}

/** The columns of a run row that tell the status of the task the run holds. */
export type TaskStateRow = Pick<
  RunEntity,
  'status' | 'taskStatus' | 'state' | 'stateReason' | 'mergeOutcome' | 'currentStep'
>;

/** The select expression of a raw read over the run table `alias`: the run's `TaskStateRow` as one JSON object. */
export function taskStateColumn(alias: string): string {
  return jsonObject([
    ['status', `${alias}.status`],
    ['taskStatus', `${alias}.task_status`],
    ['state', `${alias}.state`],
    ['stateReason', `${alias}.state_reason`],
    ['mergeOutcome', `${alias}.merge_outcome`],
    ['currentStep', `${alias}.current_step`],
  ]);
}

/** The SQL condition of a raw read over the run table `alias` that holds for a run that is done, merged, closed or skipped. */
export function doneRunSql(alias: string): string {
  return `${alias}.state = 'done'`;
}

/** The SQL condition of a raw read over the run table `alias` that holds for a run done with a merged outcome (`readOutcome` reads the same). */
export function mergedRunSql(alias: string): string {
  const merged = `CASE WHEN ${jsonText(`${alias}.merge_outcome`, 'merged')} IS NOT NULL THEN 1 ELSE 0 END`;
  return `(${alias}.state = 'done' AND CASE WHEN ${isJson(`${alias}.merge_outcome`)} THEN ${merged} ELSE 0 END = 1)`;
}

/**
 * The SQL condition of a raw read over the run table `alias` that holds for a run with a step going: `stepRuns` reads
 * the same. A stored reason's `on` is read as `readReason` reads it: the stored one, else its code's `WAITS` row.
 */
function stepRunsSql(alias: string): string {
  const reason = `${alias}.state_reason`;
  const code = jsonText(reason, 'code');
  const on = jsonText(reason, 'on');
  const placeWait = STEP_PLACE_WAITS.map(
    (waitCode) => `(${code} = '${waitCode}' AND COALESCE(${on}, '${WAITS[waitCode].on}') = 'place')`,
  ).join(' OR ');
  const waitsForPlace = `CASE WHEN ${isJson(reason)} THEN CASE WHEN (${placeWait}) THEN 1 ELSE 0 END ELSE 0 END = 1`;
  return `(${alias}.state = 'working' OR (${alias}.state = 'waiting' AND ${waitsForPlace}))`;
}

/** The SQL condition of a raw read over the run table `alias` that holds for a stored wait reason whose code is `code`. */
function reasonCodeSql(alias: string, code: string): string {
  const reason = `${alias}.state_reason`;
  const codeIs = `CASE WHEN ${jsonText(reason, 'code')} = '${code}' THEN 1 ELSE 0 END`;
  return `CASE WHEN ${isJson(reason)} THEN ${codeIs} ELSE 0 END = 1`;
}

/** The SQL condition of a raw read over the run table `alias` that holds for a run waiting for its turn (`REASON.queued`). */
function queuedSql(alias: string): string {
  return `(${alias}.state = 'waiting' AND ${reasonCodeSql(alias, REASON.queued)})`;
}

/**
 * The SQL condition of a raw read over the run table `alias` that holds for a run whose step is not one that holds no
 * place: not its pipeline step, which waits for CI, and not an epic's split pass over its parts (`runner` says `split`).
 */
function placeStepSql(alias: string): string {
  return `${alias}.current_step <> 'pipeline' AND NOT (${alias}.current_step = 'implement' AND ${alias}.runner = 'split')`;
}

/**
 * The SQL condition of a raw read over the run table `alias` that holds for a driven run between its steps: a run that
 * failed while its drive tries again, or one waiting with no reason or returned to implement, and not a run at a wait of
 * its own.
 */
function drivenWaitSql(alias: string): string {
  const noReason = `${alias}.state_reason IS NULL`;
  return `(${alias}.state = 'failed' OR (${alias}.state = 'waiting' AND (${noReason} OR ${reasonCodeSql(alias, REASON.returned)})))`;
}

/** The ids of the runs whose start a person sent and no claim took yet. */
const PENDING_STARTS = `SELECT c.run_id AS id FROM commands c WHERE c.state IN ('accepted', 'executing') AND c.type = 'start' AND c.run_id IS NOT NULL`;

/** The SQL condition of a raw read over the run table `alias` that holds for a run whose start a person sent and no claim took yet. */
function startPendingSql(alias: string): string {
  return `${alias}.id IN (${PENDING_STARTS})`;
}

/**
 * The SQL condition of a raw read over the run table `alias` that holds for a run with a step going that holds a place:
 * a step going (`stepRunsSql`) in a step that holds a place (`placeStepSql`); or a run waiting for its turn (`queuedSql`).
 * `backlog_id` plays no part: a task, a part and a run alike.
 */
function stepHoldsSql(alias: string): string {
  const going = `(${stepRunsSql(alias)} AND ${placeStepSql(alias)})`;
  return `(${alias}.state IN ('working', 'waiting') AND (${going} OR ${queuedSql(alias)}))`;
}

/** The SQL condition of a raw read over the run table `alias` that holds for a driven run between its steps (`drivenWaitSql`) in a step that holds a place. */
function drivenHoldsSql(alias: string): string {
  return `(${drivenWaitSql(alias)} AND ${placeStepSql(alias)})`;
}

/** A run that holds a place: its id, and the id of the run it is a part of (null for a run of its own). */
export interface PlaceHolder {
  id: number;
  parentRunId: number | null;
}

/**
 * The runs on the whole server that hold a place, each once, in one query: the runs that hold one by their
 * step or their turn (`stepHoldsSql`), the runs whose start a person sent and no claim took yet, and, when `driven` is
 * given, the driven runs between their steps (`drivenHoldsSql`). The branches are a union of their ids, so each reads
 * by its own index and not by one scan of the run table; the union is joined to the run table by its primary key to
 * read each run's parent. Only the driven branch has parameters, so its numbering starts at one.
 */
export async function heldPlaces(manager: EntityManager, driven: readonly string[] = []): Promise<PlaceHolder[]> {
  const stepped = manager
    .createQueryBuilder(RunEntity, 'run')
    .select('run.id', 'id')
    .where(stepHoldsSql('run'))
    .getQuery();
  const branches = [stepped, PENDING_STARTS];
  const parameters: unknown[] = [];
  if (driven.length > 0) {
    const [drivenSql, drivenParameters]: [string, unknown[]] = manager
      .createQueryBuilder(RunEntity, 'run')
      .select('run.id', 'id')
      .where(drivenHoldsSql('run'))
      .andWhere('run.key IN (:...driven)', { driven: [...driven] })
      .getQueryAndParameters();
    branches.push(drivenSql);
    parameters.push(...drivenParameters);
  }
  const rows: { id: number; parentRunId: number | null }[] = await manager.query(
    `SELECT run.id AS id, run.parent_run_id AS "parentRunId" FROM (${branches.join(' UNION ')}) AS held_runs JOIN runs AS run ON run.id = held_runs.id`,
    parameters,
  );
  return rows.map((row) => ({ id: Number(row.id), parentRunId: row.parentRunId === null ? null : Number(row.parentRunId) }));
}

/**
 * The keys of the runs queued for their turn, a backlog task or a part, with no start command accepted or executing: a
 * start whose claim never came. One query; its `status = 'waiting'` is the partial index of the waiting runs.
 */
export async function unclaimedStarts(manager: EntityManager): Promise<string[]> {
  const rows = await manager
    .createQueryBuilder(RunEntity, 'run')
    .select('run.key', 'key')
    .where(`run.status = 'waiting'`)
    .andWhere(queuedSql('run'))
    .andWhere(`NOT ${startPendingSql('run')}`)
    .getRawMany<{ key: string }>();
  return rows.map((row) => row.key);
}

/** The SQL condition of a raw read over the run table `alias` that holds for a run done with no merge outcome: a skipped run. */
export function skippedRunSql(alias: string): string {
  return `(${alias}.state = 'done' AND COALESCE(${alias}.merge_outcome, '') = '')`;
}
