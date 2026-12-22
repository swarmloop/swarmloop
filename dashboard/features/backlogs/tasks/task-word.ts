import { etaPhase } from '@contract/views/eta';
import { taskStateWord, type StateWord } from '@contract/states/state-words';
import { localTime } from '../../../lib/format/format';
import type { Task } from '../drag/milestone-groups';

/**
 * The word of a task: its run's own word while the run is held by its planner, waits for a person or has failed, else
 * the task's own.
 */
export function taskWord(task: Task): StateWord {
  const { run } = task;
  const phase = run ? etaPhase(run.state, run.stateReason) : null;
  const ownWord = phase === 'person' || phase === 'held';
  return taskStateWord(run && ownWord ? { status: task.status, run } : { status: task.status }, localTime);
}
