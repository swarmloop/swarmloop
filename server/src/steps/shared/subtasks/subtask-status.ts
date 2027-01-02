import { storedState, readOutcome } from '../../../history/run-state';
import type { RunEntity } from '../../../history/entities';
import { blockedOnPerson } from '../../../contract/states/waits';
import { settled, type Subtask, type SubtaskStatus } from '../../../contract/steps/subtask';
import { REASON } from '../../../contract/reasons/reason-words';
import type { TaskMove } from './subtask-ops';

/**
 * The status of a task that its run gives. A task whose move is queued or running is running, in any state of its
 * run, because its worktrees are not on the new tip yet. Otherwise a run whose merge is recorded is merged, whoever
 * merged it, and a blocked or failed run is blocked, with a failed move or none.
 */
export function taskStatusOf(task: Subtask, child: RunEntity, move: TaskMove | null = null): SubtaskStatus {
  if (move?.kind === 'moving') return 'running';
  const { state, reason, outcome } = storedState(child);
  if (outcome === 'merged') return 'merged';
  if (child.status === 'done' && outcome !== 'skipped') return 'green';
  if (blockedOnPerson(state, reason) || state === 'failed') return 'blocked';
  return task.status === 'running' || !waitsAtRequirements(child) ? 'running' : 'waiting';
}

/** A run that waits at requirements is one that no start has taken yet. */
function waitsAtRequirements(child: RunEntity): boolean {
  return child.status === 'waiting' && child.currentStep === 'requirements';
}

/** True when the run has never started: it waits at requirements and has no attempt, which a started run leaves as a visit. */
export function neverStarted(child: RunEntity, visited: boolean): boolean {
  return waitsAtRequirements(child) && !visited;
}

/** True when the run never started and no start of it is on its way: a run queued for its turn is a start on its way. */
export function neverLaunched(child: RunEntity, visited: boolean): boolean {
  return neverStarted(child, visited) && storedState(child).reason?.code !== REASON.queued;
}

/**
 * The merge commit per repository name that the merge outcome of a run records; a merge without a sha gives ''. An
 * outcome keys its facts by host project, and a run stored before that by repository name: a key that is the project of
 * a repository gives that repository, any other key is kept.
 */
export function mergedOf(
  child: RunEntity,
  repositories: readonly { repo: string; project: string }[],
): Record<string, string> | undefined {
  const outcome = readOutcome(child.mergeOutcome);
  if (!outcome || !('merged' in outcome)) return undefined;
  return Object.fromEntries(
    Object.entries(outcome.merged).map(([key, fact]) => [
      repositories.find((found) => found.project === key)?.repo ?? key,
      fact.sha ?? '',
    ]),
  );
}

const MOVING_NOTE = "moving onto the epic's new tip";

/** What the epic says of a task that it reads by its move. */
export function moveNote(move: TaskMove): string {
  return move.kind === 'moving' ? MOVING_NOTE : `its move onto the epic's new tip failed: ${move.reason}`;
}

/**
 * True when the task is not settled and its run gives it another status than the document does, or the document
 * still says the task is moving after its move has ended: the end of a move may leave the run's status as it was.
 */
export function disagrees(task: Subtask, child: RunEntity, move: TaskMove | null = null): boolean {
  if (settled(task)) return false;
  return taskStatusOf(task, child, move) !== task.status || (move === null && task.note === MOVING_NOTE);
}

/** A part of an epic as its line shows it: the task it runs and the state of its run. */
export interface PartLine {
  taskId: string | null;
  status: string;
}

/**
 * The task ids of the epic's parts that have ended: a part that is done, or whose task the list no longer holds. An added
 * task may not take one of them, since that part's run stays as it ended and cannot start again.
 */
export function endedTaskIds(parts: readonly PartLine[], tasks: readonly Pick<Subtask, 'id'>[]): string[] {
  const listed = new Set(tasks.map((task) => task.id));
  return parts.flatMap((part) =>
    part.taskId && (part.status === 'done' || !listed.has(part.taskId)) ? [part.taskId] : [],
  );
}
