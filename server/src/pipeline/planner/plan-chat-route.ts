import type { RunEntity } from '../../history/entities';
import { STEPS, type StepName } from '../../contract/steps/steps';
import type { RunOutcome, RunState, StateReason } from '../../contract/states/run-state';
import { blockedOnPerson, stepRuns, waitsOnMerge } from '../../contract/states/waits';

/** Where a person's message goes. `to-parent` is a message to a subtask that ended: its planner is the parent's. */
export type MessageTurn = 'answer' | 'planning' | 'amend' | 'add-tasks' | 'reopen' | 'follow-up' | 'to-parent';

/** What the route of a message depends on besides the run's row. */
interface TurnContext {
  state: RunState;
  /** Why the run is in its state: a wait on a person or on its merge reads from it. */
  reason?: StateReason | null;
  /** How a done run ended. */
  outcome?: RunOutcome | null;
  /** The key of the parent run, for a subtask. */
  parentKey?: string;
  /** How many questions or paste items still wait for their answer; an item that carries its answer is not counted. */
  openItems: number;
  /** True when the run's plan holds tasks. A run that may split but made one plan has none and is amended. */
  split?: boolean;
}

/** Runs whose work ended without a merge request waiting to be merged. */
function ended({ state, outcome }: TurnContext): boolean {
  return state === 'done' && (outcome === 'merged' || outcome === 'closed');
}

/** Runs that stand still without being done: their planner answers a message in a turn of its own. */
function standsStill({ state, reason }: TurnContext): boolean {
  return state === 'stopped' || state === 'failed' || blockedOnPerson(state, reason);
}

/** Runs that stand still with work left or done: a message reopens them. */
function reopened(context: TurnContext): boolean {
  return waitsOnMerge(context.state, context.reason) || standsStill(context);
}

/** True once the run reached implement, so the plan is amended and not made again. */
function implementStarted(step: string): boolean {
  return STEPS.indexOf(step as StepName) >= STEPS.indexOf('implement');
}

/** How many of the items still wait for their answer: the count `openItems` takes. */
export function waitingItems(items: readonly { answer: string }[]): number {
  return items.filter((item) => !item.answer.trim()).length;
}

/** The one rule per place of a run that says what a message does. */
export function messageTurn(run: Pick<RunEntity, 'currentStep' | 'workspace'>, context: TurnContext): MessageTurn {
  if (ended(context) || run.workspace === 'removed') return context.parentKey ? 'to-parent' : 'follow-up';
  if (context.openItems > 0 && !stepRuns(context.state, context.reason)) return 'answer';
  if (!implementStarted(run.currentStep)) return 'planning';
  if (reopened(context)) return 'reopen';
  return context.split && !context.parentKey ? 'add-tasks' : 'amend';
}
