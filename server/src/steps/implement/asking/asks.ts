import type { RunEntity } from '../../../history/entities';
import { isSubtask } from '../../../contract/steps/subtask';
import type { ImplementationResult } from '../../../agent-result/definitions/implementation/implementation';
import type { ModelStepContext } from '../../model-step-context';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ExchangeFacts } from '../../shared/starters/exchange-facts';
import type { StarterExchange, StarterOutcome } from '../../shared/starters/starter-exchange';
import { withAssumed } from './question';

/**
 * What the server checks on an implement answer after its schema: it changed something, or a subtask waits for a
 * sibling, or the step asks or hands something back, and what a subtask decided is about its own items. An answer to
 * a checks return that leaves the files as the return found them and does not ask is refused whatever it says: it
 * would only run the same failing check again.
 */
export function implementErrors(
  run: RunEntity,
  value: ImplementationResult,
  mayQuestion: boolean,
  exchange: StarterExchange,
  facts: ExchangeFacts,
  unchangedSinceChecks: boolean,
): string[] {
  const errors = exchange.check(run, value, facts, 'implement');
  const asking = mayQuestion && Boolean(value.question?.trim() || value.outOfScope?.length || value.needs?.length);
  const waits = asking || (isSubtask(run) && Boolean(value.needs?.length));
  if (waits) return errors;
  if (value.implementation.length === 0) {
    errors.push('implementation: must list what you changed');
  } else if (unchangedSinceChecks) {
    errors.push(
      'implementation: the files are unchanged since the checks return; fix the failing check, or ask through `question` or `needs`',
    );
  }
  return errors;
}

/**
 * What an implement answer hands back, acted on in the one place: the result of a visit that waits (for a sibling,
 * for the planner, for the planner of the parent), or the choices the step made itself.
 */
export function implementExchange(
  exchange: StarterExchange,
  ctx: ModelStepContext,
  visit: { mayAsk: boolean },
  value: ImplementationResult,
): Promise<StarterOutcome> {
  const needsOutputs = [{ artifact: ARTIFACTS.implementationResult, value }];
  return exchange.act(ctx, value, { step: 'implement', route: 'chat', outputs: [], needsOutputs, ...visit });
}

/** The handoff text with one `assumed:` line after it for each choice the step made itself. */
export function withAssumptions(handoff: string, choices: readonly string[]): string {
  return choices.reduce(withAssumed, handoff);
}
