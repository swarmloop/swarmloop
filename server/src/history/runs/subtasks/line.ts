import { STATE_READ_COLUMNS } from '../../run-state';
import { KEPT_RUN_FIELDS, type RunEntity } from '../run.entity';

/** The columns a subtask line shows: no brief, no files, no text a list does not use. */
export const SUBTASK_LINE_COLUMNS = [
  'id',
  'key',
  'parentRunId',
  'taskId',
  'title',
  'status',
  'taskStatus',
  ...STATE_READ_COLUMNS,
  'mergeOutcome',
  'currentStep',
  'attemptsReview',
  'attemptsPipeline',
  'attemptsChecks',
  'createdAt',
  'updatedAt',
  'doneAt',
  'endedAt',
  'revision',
  ...KEPT_RUN_FIELDS,
] as const satisfies readonly (keyof RunEntity)[];

/** A subtask of an epic as a list shows it. */
export type SubtaskLine = Pick<RunEntity, (typeof SUBTASK_LINE_COLUMNS)[number]>;
