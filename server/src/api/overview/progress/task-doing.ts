import type { RunSummary } from '../../../contract/api';
import { stateWord } from '../../../contract/states/state-words';

/** The word of each step a working task is in. A step with no word here reads as its state word. */
const STEP_WORDS: Record<string, string> = {
  implement: 'Implementing',
  'implement-improve': 'Implementing',
  'code-review': 'Reviewing',
  checks: 'Checks',
  commit: 'CI',
  'merge-request': 'CI',
  pipeline: 'CI',
};

/** What a task of an epic does now, in a plain word. `siblings` are the other tasks of the same epic. */
export function taskDoing(row: RunSummary, siblings: readonly RunSummary[]): string {
  if (row.state === 'done' && row.outcome === 'merged') return 'Merged';
  const reason = row.stateReason;
  if (row.state === 'waiting' && reason?.on === 'run' && reason.task) {
    const sibling = siblings.find((other) => other.taskId === reason.task);
    if (sibling) return `Waits for ${sibling.key}`;
  }
  if (row.state === 'working' && STEP_WORDS[row.currentStep]) return STEP_WORDS[row.currentStep];
  return stateWord(row.state, reason, { subtask: true, outcome: row.outcome }, (iso) => iso).word;
}
