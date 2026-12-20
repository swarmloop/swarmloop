import type { StepView } from '../../../contract/api';
import type { StepEvent } from '../../../contract/steps/step-events';
import { viewRead } from '../../../contract/views/live-parts';
import { isSpendOnly, type LiveChange } from '../../../live/change';
import type { WatchDefinition } from '../../../live/watch-registry';

/** What the step watch needs: the step route's own read. */
type StepRead = (key: string, step: string) => Promise<StepView>;

/** True when a change of the run moves the step view: a visit, check or review round of the step, any document, a change of the run row (its state shows in the open visit), or the run's removal. */
function moves(change: LiveChange, query: { key: string; step: string }): boolean {
  if (change.key !== query.key) {
    return false;
  }
  switch (change.kind) {
    case 'visit':
    case 'check':
    case 'review-round':
      return change.step === query.step;
    case 'document':
    case 'removed':
      return true;
    case 'run':
      // An in-flight spend writes the cost alone, which the step view does not show.
      return !isSpendOnly(change);
    case 'agent':
    case 'label':
    case 'loop':
      return false;
  }
}

/** True for a stored step event that moves the step view: a command that started or finished changes the command running now, and an attempt that started opens a visit. Any other event shows through the `events` and `transcript` messages. */
export function movesStepView(event: StepEvent): boolean {
  return event.kind === 'command.started' || event.kind === 'command.finished' || event.kind === 'attempt.started';
}

/** The watched step view: the whole view first, then the keys of the step route's answer that differ. */
export function stepWatch(read: StepRead): WatchDefinition {
  const own = (query: unknown) => query as { key: string; step: string };
  const watched = viewRead<unknown, StepView>((query) => read(own(query).key, own(query).step));
  return {
    first: (query, login) => watched.first(query, login),
    next: (query, login, state) => watched.next(query, login, state as StepView),
    heeds: (changes, _backlog, query) => changes.some((change) => moves(change, own(query))),
  };
}
