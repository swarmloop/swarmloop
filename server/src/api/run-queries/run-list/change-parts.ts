import type { LiveChange } from '../../../live/change';

/** A part of a run list row that is read apart from the run's own row. */
export type RowPart = 'row' | 'state' | 'duration' | 'figures' | 'plan' | 'requirements' | 'label' | 'steps';

/** Every part: what a run the list does not keep yet is read with. */
export const ALL_PARTS: readonly RowPart[] = [
  'row',
  'state',
  'duration',
  'figures',
  'plan',
  'requirements',
  'label',
  'steps',
];

/** The run columns each part is worked out from. */
const COLUMN_PARTS: ReadonlyArray<[RowPart, readonly string[]]> = [
  ['state', ['status', 'currentStep', 'state', 'stateReason', 'mergeOutcome']],
  ['duration', ['status', 'doneAt', 'endedAt', 'activeMs']],
  ['figures', ['status', 'doneAt', 'endedAt', 'spentUsd']],
  ['requirements', ['title']],
  ['label', ['backlogId', 'taskId']],
];

/** The parts a change of the pipeline's claim on a run feeds: its own state. */
export const CLAIM_PARTS: readonly RowPart[] = ['state'];

/** The columns of a child that feed a part of its parent's row: a new place under a parent changes the parent's plan, and a child's spend the epic's kept cost. */
const PARENT_PARTS: ReadonlyArray<[RowPart, readonly string[]]> = [
  ['plan', ['parentRunId']],
  ['figures', ['spentUsd']],
];

/** The columns of a child that its parent's row shows: task counts, the look flag and the epic figures. */
const PARENT_COLUMNS: readonly string[] = [
  'status',
  'currentStep',
  'state',
  'stateReason',
  'mergeOutcome',
  'spentUsd',
  'doneAt',
  'endedAt',
  'parentRunId',
  'taskId',
  'eta',
];

/** The parts of a row a change feeds; none when the change touches nothing the row shows. */
export function partsOf(change: LiveChange): RowPart[] {
  switch (change.kind) {
    case 'run':
      return [
        'row',
        ...COLUMN_PARTS.filter(([, columns]) => columns.some((column) => change.columns.includes(column))).map(
          ([part]) => part,
        ),
      ];
    case 'document':
      if (change.document === 'subtasks') return ['plan'];
      return change.document === 'requirements' ? ['requirements'] : [];
    case 'visit':
      return ['duration', 'steps'];
    case 'label':
      return ['label'];
    case 'agent':
      return ['figures'];
    case 'removed':
      return ['row'];
    case 'status':
      return ['steps'];
    case 'loop':
    case 'check':
      return [];
  }
}

/** Whether the change of a subtask run moves what its parent's row shows. */
export function touchesParent(change: LiveChange): boolean {
  switch (change.kind) {
    case 'run':
      return PARENT_COLUMNS.some((column) => change.columns.includes(column));
    case 'removed':
    case 'agent':
      return true;
    case 'document':
    case 'visit':
    case 'loop':
    case 'status':
    case 'check':
    case 'label':
      return false;
  }
}

/** The parts of its parent's row that a change of a run feeds; a creation lists every column, so it feeds them too. */
export function parentPartsOf(change: LiveChange): RowPart[] {
  // A call written for a run adds to its parent's kept epic cost in the same transaction.
  if (change.kind === 'agent') return ['figures'];
  if (change.kind !== 'run') return [];
  return PARENT_PARTS.filter(([, columns]) => columns.some((column) => change.columns.includes(column))).map(
    ([part]) => part,
  );
}
