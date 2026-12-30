import { describe, expect, it } from 'vitest';
import type { FlowView } from '@contract/api';
import { ERROR_CODES } from '@contract/reasons/error-codes';
import { REASON } from '@contract/reasons/reason-words';
import type { StateReason } from '@contract/states/run-state';
import { REVIEW_STEPS, STEPS } from '@contract/steps/steps';
import { flowView } from '../../../../test/fixtures/fixtures';
import { stripStep } from './scene-of';

type Edge = FlowView['returns'][number];

/** A run whose board has one current card, `step`, and whose state and reason the test sets. */
function flowAt(step: string, overrides: Partial<FlowView> = {}): FlowView {
  return flowView({
    currentStep: step,
    phases: [{ phase: 'implementation', steps: [{ name: step, status: 'running', current: true, attempts: 1 }] }],
    ...overrides,
  });
}

const reason = (code: string, message = 'Waiting'): StateReason => ({ code, message });

describe('stripStep: the scene of each step', () => {
  it.each([...STEPS, ...REVIEW_STEPS])('gives %s a scene and its joke', (step) => {
    const strip = stripStep(flowAt(step));

    expect(strip?.joke).toBeTruthy();
    expect(strip?.word).toBeTruthy();
  });

  it.each([
    ['requirements', 'coffee: 7 · ideas: 0'],
    ['prepare', 'naps: 3 · regrets: 0'],
    ['implement-improve', 'coffee: 7 · ideas: 0'],
    ['code-review-code', 'cups moved: 12 · tea: none'],
    ['done', 'bugs befriended: 1'],
  ])('gives %s the joke of its place in the board: %s', (step, joke) => {
    expect(stripStep(flowAt(step))?.joke).toBe(joke);
  });

  it('gives the report card its own scene, after the three reviewers', () => {
    const flow = flowView({
      currentStep: 'code-review',
      phases: [
        {
          phase: 'code-review',
          steps: [
            { name: 'code-review-requirements', status: 'done', current: false, attempts: 1 },
            { name: 'code-review-code', status: 'done', current: false, attempts: 1 },
            { name: 'code-review-behavior', status: 'done', current: false, attempts: 1 },
            { name: 'code-review', status: 'running', current: true, attempts: 1 },
          ],
        },
      ],
    });

    expect(stripStep(flow)?.word).toBe('Blahblahing');
  });

  it('gives an old stored reviewer the requirements reviewer scene', () => {
    expect(stripStep(flowAt('code-review-quality'))?.word).toBe('Nodding');
  });

  it('gives the first reviewer when the run is at code review with no reviewer current', () => {
    const flow = flowView({ currentStep: 'code-review', phases: [] });

    expect(stripStep(flow)?.word).toBe('Nodding');
  });

  it('gives the first current reviewer in board order when several work at once', () => {
    const flow = flowView({
      currentStep: 'code-review',
      phases: [
        {
          phase: 'code-review',
          steps: [
            { name: 'code-review-requirements', status: 'done', current: false, attempts: 1 },
            { name: 'code-review-code', status: 'running', current: true, attempts: 1 },
            { name: 'code-review-behavior', status: 'running', current: true, attempts: 1 },
          ],
        },
      ],
    });

    expect(stripStep(flow)?.word).toBe('Nitpickling');
  });
});

describe('stripStep: when the strip shows', () => {
  it.each([
    ['a working run', {}],
    ['a waiting run with no reason', { state: 'waiting' as const, stateReason: null }],
    ['a run queued to start', { state: 'waiting' as const, stateReason: reason(REASON.queued) }],
    ['a run returned to the step', { state: 'waiting' as const, stateReason: reason(REASON.returned) }],
  ])('shows the step scene for %s', (_, overrides) => {
    expect(stripStep(flowAt('implement', overrides))?.word).toBe('Boondoggling');
  });

  it('shows the sleeping scene while the run waits for its usage limit, at any step', () => {
    const flow = flowAt('implement', {
      state: 'waiting',
      stateReason: reason(ERROR_CODES.RUNTIME_LIMIT, 'Paused'),
    });

    expect(stripStep(flow)?.word).toBe('Hibernating');
    expect(stripStep({ ...flow, currentStep: 'plan' })?.word).toBe('Hibernating');
  });

  it('shows the moonwalking scene when the run reads Merged', () => {
    const flow = flowAt('done', { state: 'done', status: 'done', outcome: 'merged' });

    expect(stripStep(flow)?.word).toBe('Moonwalking');
  });

  it.each([
    ['waiting for a person', { state: 'waiting' as const, stateReason: reason(ERROR_CODES.GIT_AUTH) }],
    ['waiting for the planner', { state: 'waiting' as const, stateReason: reason(REASON.asksPlanner) }],
    ['waiting for a place', { state: 'waiting' as const, stateReason: reason(REASON.agentPlace) }],
    ['waiting for another run', { state: 'waiting' as const, stateReason: reason(ERROR_CODES.SUBTASKS_RUNNING) }],
    ['ready to merge', { state: 'waiting' as const, stateReason: reason(REASON.readyToMerge) }],
    ['not started', { state: 'waiting' as const, stateReason: reason(REASON.notStarted) }],
    ['failed', { state: 'failed' as const }],
    ['stopped', { state: 'stopped' as const }],
    ['closed', { state: 'done' as const, status: 'done', outcome: 'closed' as const }],
    ['skipped', { state: 'done' as const, status: 'done', outcome: 'skipped' as const }],
  ])('shows no strip for a run %s', (_, overrides) => {
    expect(stripStep(flowAt('implement', overrides))).toBeNull();
  });
});

describe('stripStep: a return to implement', () => {
  const at = (hour: number): string => `2026-01-01T${String(hour).padStart(2, '0')}:00:00.000Z`;
  const returnToImplement: Edge = { counter: 'review', count: 1, from: 'code-review', to: 'implement', at: at(10) };
  const conflictRebase: Edge = { counter: 'rebase', count: 1, from: 'pipeline', to: 'implement', at: at(11) };

  it('gives Sisyphusing while implement works on a return', () => {
    const flow = flowAt('implement', { returns: [returnToImplement] });

    expect(stripStep(flow)?.word).toBe('Sisyphusing');
  });

  it('gives implement its own scene when a conflict rebase is the newer line', () => {
    const flow = flowAt('implement', { returns: [returnToImplement, conflictRebase] });

    expect(stripStep(flow)?.word).toBe('Boondoggling');
  });

  it('gives Sisyphusing again when a return is newer than the rebase', () => {
    const newerReturn: Edge = { ...returnToImplement, at: at(12) };
    const flow = flowAt('implement', { returns: [conflictRebase, newerReturn] });

    expect(stripStep(flow)?.word).toBe('Sisyphusing');
  });

  it('treats a line with no time as the oldest', () => {
    const undated: Edge = { counter: 'rebase', count: 1, from: 'pipeline', to: 'implement' };
    const flow = flowAt('implement', { returns: [undated, returnToImplement] });

    expect(stripStep(flow)?.word).toBe('Sisyphusing');
  });
});
