import type { StepName } from '../../contract/steps/steps';
import { heldCode, waitOf, waitOrFail } from '../../contract/states/waits';
import type { Route } from './step-contract';

/** What a person does with a run that waits on them. */
export const PERSON_ACTION = 'Fix the cause and press Resume, or press Replay to run the step again.';

/** Who acts on a run its planner holds: the planner, and a person only when the planner passes the stop on. */
export const HELD_ACTION =
  'The planner that holds this run acts on it; a person is asked only if it passes the stop on.';

interface RouteEnd {
  outcome: 'ok' | 'failed' | 'waiting';
  exitCode: number;
  moveTo?: StepName;
}

/** Whether a code's wait is one a person clears: its row waits on a person, or ends with one. */
function waitsOnPerson(code: unknown): boolean {
  const wait = waitOf(code);
  return wait?.on === 'person' || wait?.end === 'person';
}

/** The end a route stands for. Fail and a wait on a person exit 1, every other route exits 0, unless `exitCode` says otherwise. */
export function routeToEnd(route: Route, exitCode?: number): RouteEnd {
  switch (route.to) {
    case 'next':
      return end('ok', exitCode ?? 0);
    case 'jump':
      return end('ok', exitCode ?? 0, route.step);
    case 'return':
      return end('waiting', exitCode ?? 0, route.step);
    case 'wait':
      return end('waiting', exitCode ?? (waitsOnPerson(route.code) ? 1 : 0));
    case 'fail':
      return end('failed', exitCode ?? 1);
  }
}

/** A text as the end of a sentence: one period, whether or not the text already ends with one. */
export function asSentence(text: string): string {
  return text.endsWith('.') ? text : `${text}.`;
}

/**
 * The reason text of a run that waits on `code`: the message, then the sentence of who acts on it. A held code names its
 * planner, a person's code says what a person does, and any other code keeps the message as it is. A message that already ends
 * with the sentence is returned as it is, so the sentence is never said twice.
 */
export function reasonText(code: string, message: string): string {
  const action = heldCode(code) ? HELD_ACTION : waitsOnPerson(code) ? PERSON_ACTION : null;
  if (!action || message.endsWith(action)) return message;
  return `${asSentence(message)} ${action}`;
}

/** The route of a step that cannot go on: a wait when the code has a row in WAITS, a failure with the code otherwise. */
export function stopRoute(code: string, message: string): Route {
  const { wait } = waitOrFail(code);
  if (!wait) return { to: 'fail', error: { code, message }, code };
  return { to: 'wait', reason: reasonText(code, message), code };
}

function end(outcome: RouteEnd['outcome'], exitCode: number, moveTo?: StepName): RouteEnd {
  return { outcome, exitCode, moveTo };
}
