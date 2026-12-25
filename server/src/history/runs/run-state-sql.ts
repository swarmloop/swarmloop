import { REASON } from '../../contract/states/run-state';
import { STEP_PLACE_WAITS, WAITS } from '../../contract/states/waits';
import { isJson, jsonObject, jsonText, likeAnyCase } from '../database/sql-dialect';
import type { RunEntity } from './run.entity';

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
export function stepRunsSql(alias: string): string {
  const reason = `${alias}.state_reason`;
  const code = jsonText(reason, 'code');
  const on = jsonText(reason, 'on');
  const placeWait = STEP_PLACE_WAITS.map(
    (waitCode) => `(${code} = '${waitCode}' AND COALESCE(${on}, '${WAITS[waitCode].on}') = 'place')`,
  ).join(' OR ');
  const waitsForPlace = `CASE WHEN ${isJson(reason)} THEN CASE WHEN (${placeWait}) THEN 1 ELSE 0 END ELSE 0 END = 1`;
  return `(${alias}.state = 'working' OR (${alias}.state = 'waiting' AND ${waitsForPlace}))`;
}

/** The SQL condition of a raw read over the run table `alias` that holds for a run done with no merge outcome: a skipped run. */
export function skippedRunSql(alias: string): string {
  return `(${alias}.state = 'done' AND COALESCE(${alias}.merge_outcome, '') = '')`;
}
