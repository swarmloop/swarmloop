import type { StepProgress } from '@contract/views/run-progress';
import type { Segment } from './segments';

/** The bar of a run's steps or a milestone's tasks: done, running, waiting and blocked, in that order. */
export function stepSegments(counts: StepProgress): Segment[] {
  return [
    { key: 'done', value: counts.done, color: 'success.main', label: 'done' },
    { key: 'running', value: counts.running, color: 'info.main', label: 'running' },
    { key: 'waiting', value: counts.waiting, color: 'action.disabled', label: 'waiting' },
    { key: 'blocked', value: counts.blocked, color: 'error.main', label: 'blocked' },
  ];
}
