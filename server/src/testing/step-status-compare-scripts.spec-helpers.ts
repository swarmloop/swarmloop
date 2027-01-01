import { RunRepository } from '../history/runs/run.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { PLAN_CHANGE, type BlockAgentRunner, type ScriptedAnswer } from './result-answer';
import { compareAt, type Event, type Flow } from './step-status-compare.spec-helpers';

/** The fake clock moved before each step launch that is not a reviewer's, so every step start has its own instant. */
const STEP_MS = 60_000;
export function stepsHaveOwnInstants(flow: Flow, blocks: BlockAgentRunner): void {
  const run = blocks.run.bind(blocks);
  blocks.run = async (input) => {
    if (!input.step.startsWith('code-review-')) flow.app.clock.advance(STEP_MS);
    return run(input);
  };
}

/**
 * Compares the run before each agent launch. A step in `held` is not compared here: its launch runs while other reviewers
 * still write, so the scenario compares it once every reviewer that could write is held.
 */
export function watchLaunches(
  flow: Flow,
  blocks: BlockAgentRunner,
  key: string,
  events: Event[],
  held: readonly string[] = [],
): void {
  const run = blocks.run.bind(blocks);
  blocks.run = async (input) => {
    if (!held.includes(input.step)) events.push(await compareAt(flow, key, `launch ${input.step}`));
    return run(input);
  };
}

/** Waits until each step has a finished visit stored: the state a reviewer's end leaves, not a time. */
export async function untilVisitsStored(flow: Flow, key: string, steps: readonly string[]): Promise<void> {
  const run = await flow.app.app.get(RunRepository).findRun(key);
  if (!run) throw new Error(`no run ${key}`);
  const visits = flow.app.app.get(VisitRepository);
  for (;;) {
    const stored = new Set((await visits.listStats(run.id)).map((stat) => stat.step));
    if (steps.every((step) => stored.has(step))) return;
  }
}

export const block = (value: unknown): ScriptedAnswer => ({ block: value });
export const firstPlan = block({
  summary: ['planned'],
  change: PLAN_CHANGE,
  plan: ['add the field - files: a.ts - proof: a.spec.ts'],
  covers: [['R1']],
});
export const done = block({ implementation: ['changed the field'], summary: ['implemented the plan'] });
const missing = [{ id: 'R1', status: 'missing', note: 'not there' }];
export const returns = block({
  decision: 'return',
  review: 'The field is missing.',
  summary: ['one finding'],
  requirements: missing,
});
export const asks = (review: string, question: string) =>
  block({ decision: 'return', review, summary: ['one finding'], question, requirements: missing });
/** The requirements reviewer's first decision: it passes, with no reason, which only a reviewer that decides again gives. */
export const met = block({
  decision: 'ok',
  review: 'The field is there.',
  summary: ['met'],
  requirements: [{ id: 'R1', status: 'met', note: 'in the diff' }],
});
/** The requirements reviewer's answer after the person's reply: it decides again, so the reason is required. */
export const metAgain = block({
  decision: 'ok',
  review: 'The field is there.',
  summary: ['met'],
  reason: 'The answer holds.',
  requirements: [{ id: 'R1', status: 'met', note: 'in the diff' }],
});
/** A passing answer of the code and behavior reviewers: their schema has no requirements field. */
export const passes = block({
  decision: 'ok',
  review: 'The field is there.',
  summary: ['passes'],
});
export const answer = (finding: 'holds' | 'ruled-out', reply: string) => block({ reply, finding });

/**
 * Reads each scripted answer with the product's own reader, through the check the launcher hands the runner, and lists the
 * calls whose answer is refused. A scenario that means a refusal names its steps in `refusing`.
 */
export function checkAnswers(
  runner: { run: (input: never) => Promise<unknown> },
  refusing: readonly string[] = [],
): string[] {
  const refused: string[] = [];
  const run = runner.run.bind(runner);
  runner.run = async (input: never) => {
    const result = (await run(input)) as { responseText?: string; outage?: unknown; limit?: unknown };
    const { step, answered } = input as { step: string; answered?: (text: string) => boolean };
    if (
      answered &&
      !result.outage &&
      !result.limit &&
      result.responseText &&
      !answered(result.responseText) &&
      !refusing.includes(step)
    ) {
      refused.push(step);
    }
    return result;
  };
  return refused;
}
