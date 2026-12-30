import type { FlowView } from '@contract/api';
import { ERROR_CODES } from '@contract/reasons/error-codes';
import { stateWord } from '@contract/states/state-words';
import { isReviewStep } from '@contract/steps/steps';
import { localTime } from '../../../../lib/format/format';
import { followedStep } from '../../status/followed-step';
import { expandReviewPhases, withReport } from '../../status/phases';
import { isRebase } from '../return-words';
import { HIBERNATING, SISYPHUSING, STRIP_STEPS, type StripStep } from './lines';

type ReturnEdge = FlowView['returns'][number];

/** The step the board marks as current: the first card in board order, else the step the page follows. */
function currentStep(flow: FlowView): string | null {
  const cards = expandReviewPhases(flow.phases).flatMap((phase) => withReport(phase.steps));
  return cards.find((card) => card.current)?.name ?? followedStep(flow);
}

/** A reviewer the table has no row for (a retired one, stored by an older run) reads as the requirements reviewer. */
function entryOf(step: string): StripStep | undefined {
  return STRIP_STEPS[step] ?? (isReviewStep(step) ? STRIP_STEPS['code-review-requirements'] : undefined);
}

/** The newest return that went to implement. A line with no time is the oldest. */
function newestToImplement(flow: FlowView): ReturnEdge | undefined {
  let newest: ReturnEdge | undefined;
  for (const edge of flow.returns) {
    if (edge.to === 'implement' && (!newest || (edge.at ?? '') > (newest.at ?? ''))) newest = edge;
  }
  return newest;
}

/**
 * The strip's step of a run, or null when the strip does not show. It shows only while the run reads Working, waits for
 * its agent's usage limit, or reads Merged. It never reads the step the URL selects.
 */
export function stripStep(flow: FlowView): StripStep | null {
  if (flow.state === 'waiting' && flow.stateReason?.code === ERROR_CODES.RUNTIME_LIMIT) return HIBERNATING;
  const word = stateWord(flow.state, flow.stateReason, { outcome: flow.outcome, merge: flow.merge }, localTime).word;
  if (word === 'Merged') return STRIP_STEPS.done ?? null;
  if (word !== 'Working') return null;
  const step = currentStep(flow);
  if (step === null) return null;
  const newest = step === 'implement' ? newestToImplement(flow) : undefined;
  if (newest && !isRebase(newest)) return SISYPHUSING;
  return entryOf(step) ?? null;
}
