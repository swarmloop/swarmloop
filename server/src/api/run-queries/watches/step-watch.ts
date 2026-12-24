import type { StepView } from '../../../contract/api';
import type { StepEvent } from '../../../contract/steps/step-events';
import { isSpendOnly, type LiveChange } from '../../../live/change';
import type { WatchDefinition } from '../../../live/watch-registry';
import { readStepSources, stepViewFrom, type StepDetailSources, type StepSources } from '../step-detail';
import { applyStepChanges } from './step-changes';
import { keptWatch } from './part-watch';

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

/** The watched step view: what the page is built from is kept, and a change reads and lays only the part it names. */
export function stepWatch(sourcesOf: () => StepDetailSources): WatchDefinition {
  const own = (query: unknown) => query as { key: string; step: string };
  return {
    ...keptWatch<{ key: string; step: string }, StepSources, StepView>({
      first: async ({ key, step }) => readStepSources(sourcesOf(), key, step),
      apply: (_query, kept, changes) => applyStepChanges(sourcesOf(), kept, changes),
      view: (_query, kept) => stepViewFrom(kept, sourcesOf().clock.now()),
    }),
    heeds: (changes, _backlog, query) => changes.some((change) => moves(change, own(query))),
  };
}
