import { planShapeError, type PlanResult } from '../../../../agent-result/definitions/plan/plan';
import type { PartActions } from '../../../../agent-result/definitions/starter/answer';
import { isSplit, taskErrors, unbounded, type TaskLimits } from '../../../plan/tasks';
import { namedRepository } from '../../subtasks/file-overlap';
import { alsoPlaceErrors, mechanismErrors, type MechanismName } from './mechanism-errors';
import { itemFiles } from './item-files';

/** What the server checks on a plan answer after its schema: the shape, which `needs` lifted for a subtask only, and the split. */
function shapeAndSplitErrors(value: PlanResult, limits: TaskLimits, subtask: boolean): string[] {
  if (subtask && value.needs?.length) {
    return [];
  }
  const shape = value.needs?.length ? planShapeError(value) : null;
  return [...(shape ? [shape] : []), ...(isSplit(value) ? taskErrors(value, unbounded(limits)) : [])];
}

/**
 * One line for each file that a read-only repository names, among the files of the plan items (a `keep:` item keeps its
 * files as they are, so it is skipped) and of the tasks. `readOnly` holds the names of the run's own read-only repositories.
 */
export function readOnlyErrors(items: string[], tasks: { files?: string[] }[], readOnly: string[]): string[] {
  const files = [
    ...items.filter((item) => !item.startsWith('keep:')).flatMap((item) => itemFiles(item)),
    ...tasks.flatMap((task) => task.files ?? []),
  ];
  return [...new Set(files)].flatMap((file) => {
    const repository = namedRepository(file, readOnly);
    return repository === undefined
      ? []
      : [`${file}: the repository ${repository} is read only and the file cannot be changed`];
  });
}

/** The read-only lines of the tasks a plan answer adds or changes. */
export function answerReadOnlyErrors(
  answer: Pick<PartActions, 'addTask' | 'changeTask'>,
  readOnly: string[],
): string[] {
  return readOnlyErrors([], [...(answer.addTask ?? []), ...(answer.changeTask ?? [])], readOnly);
}

/** The line for a filled `askPictures` when nothing can be asked: no drawing was redrawn in the visit and the last ask showed none that can still be approved. */
export function askPicturesErrors(value: Pick<PlanResult, 'askPictures'>, nothingToAsk: boolean): string[] {
  return value.askPictures?.trim() && nothingToAsk
    ? ['askPictures: there is no picture to ask about; draw the pictures that change, or send the plan']
    : [];
}

/**
 * The shape and split errors, the mechanism check of the names the run's Mechanisms section lists, the `also` check of its
 * places, and the read-only check of the files the answer names.
 */
export function planErrors(
  value: PlanResult,
  limits: TaskLimits,
  subtask: boolean,
  mechanisms: MechanismName[] = [],
  repos: string[] = [],
  readOnly: string[] = [],
): string[] {
  return [
    ...shapeAndSplitErrors(value, limits, subtask),
    ...mechanismErrors(value, mechanisms),
    ...alsoPlaceErrors(value, mechanisms, repos),
    ...readOnlyErrors(value.plan, value.tasks, readOnly),
  ];
}
