import { readResult } from '../../read-result';
import { block } from '../../result.spec-helpers';
import { implementation } from './implementation';
import { implementationImprove } from './improve';
import { completePlan, plan, planFor } from '../plan/plan';
import { completePlanImprove, planImprove, planImproveFor } from '../plan/improve';

const CHANGE = { type: 'fix' as const, scope: 'api', subject: 'Reject an empty title' };
const PLAN = { summary: ['why'], plan: ['add it - files: a.ts - proof: a.spec.ts'] };
const TASK = {
  id: 'a',
  title: 'Add it',
  depends: [],
  files: ['a.ts'],
  proof: 'a.spec.ts',
  description: 'Adds it.',
};
const IMPLEMENTED = { implementation: ['a'], summary: ['b'] };

const errorsOf = (definition: Parameters<typeof readResult>[0], value: unknown): string[] => {
  const read = readResult(definition, block(value));
  return read.ok ? [] : read.errors;
};

describe('change of a plan', () => {
  it('reads a plan with a change, and with a scope left out', () => {
    expect(readResult(planFor({ split: false, subtask: false }), block({ ...PLAN, change: CHANGE })).ok).toBe(true);
    expect(
      readResult(
        planFor({ split: false, subtask: false }),
        block({ ...PLAN, change: { type: 'feat', subject: 'Add it' } }),
      ).ok,
    ).toBe(true);
  });

  it('refuses a plan the run is asked for without a change', () => {
    expect(errorsOf(planFor({ split: false, subtask: false }), PLAN)).toEqual([expect.stringContaining('change')]);
    expect(errorsOf(planFor({ split: false, subtask: true }), PLAN)).toEqual([expect.stringContaining('change')]);
  });

  it('reads a stored plan that has no change, and completes it', () => {
    expect(readResult(plan, block(PLAN)).ok).toBe(true);
    expect(completePlan(PLAN).change).toBeUndefined();
  });

  it('refuses a type outside the list and a subject over 72 characters', () => {
    expect(readResult(plan, block({ ...PLAN, change: { ...CHANGE, type: 'update' } })).ok).toBe(false);
    expect(readResult(plan, block({ ...PLAN, change: { ...CHANGE, subject: 'a'.repeat(72) } })).ok).toBe(true);
    expect(readResult(plan, block({ ...PLAN, change: { ...CHANGE, subject: 'a'.repeat(73) } })).ok).toBe(false);
    expect(readResult(plan, block({ ...PLAN, change: { type: 'fix' } })).ok).toBe(false);
  });

  it('requires the change of each task of a split the run is asked for, and reads a stored task without one', () => {
    const split = (task: object) => ({
      summary: [],
      contract: [{ id: 'rule', text: 'rule', owner: 'a' }],
      tasks: [task],
      change: CHANGE,
    });
    const asked = planFor({ split: true, subtask: false });
    expect(readResult(asked, block(split({ ...TASK, change: CHANGE }))).ok).toBe(true);
    expect(errorsOf(asked, split(TASK))).toEqual([expect.stringContaining('tasks.0.change')]);
    expect(readResult(asked, block(split({ ...TASK, change: { type: 'x' } }))).ok).toBe(false);
    expect(readResult(plan, block(split(TASK))).ok).toBe(true);
  });
});

describe('change of a plan improve', () => {
  const IMPROVE = { summary: ['checked'], plan: [] };

  it('is required of an answer the run is asked for, and read when given', () => {
    expect(errorsOf(planImproveFor(false), IMPROVE)).toEqual([expect.stringContaining('change')]);
    expect(readResult(planImproveFor(false), block({ ...IMPROVE, change: CHANGE })).ok).toBe(true);
  });

  it('is kept by a stored result and optional in it', () => {
    expect(readResult(planImprove, block(IMPROVE)).ok).toBe(true);
    expect(completePlanImprove({ ...IMPROVE, change: CHANGE }).change).toEqual(CHANGE);
    expect(completePlanImprove(IMPROVE).change).toBeUndefined();
  });
});

describe('change and gitRules of an implementation', () => {
  const rules = { branch: '{type}/{slug}', commit: '{type}: {subject}', title: '[{ticket} ]{subject}' };

  it.each([
    ['implementation', implementation, IMPLEMENTED],
    ['implementation improve', implementationImprove, { summary: ['b'] }],
  ])('reads %s with both fields, with one, and with neither', (_name, definition, given) => {
    expect(readResult(definition, block({ ...given, change: CHANGE, gitRules: rules })).ok).toBe(true);
    expect(readResult(definition, block({ ...given, gitRules: { title: 'x' } })).ok).toBe(true);
    expect(readResult(definition, block(given)).ok).toBe(true);
  });

  it.each([
    ['implementation', implementation, IMPLEMENTED],
    ['implementation improve', implementationImprove, { summary: ['b'] }],
  ])('refuses an invalid change or rule in %s', (_name, definition, given) => {
    expect(readResult(definition, block({ ...given, change: { ...CHANGE, subject: 'a'.repeat(73) } })).ok).toBe(false);
    expect(readResult(definition, block({ ...given, gitRules: { branch: 5 } })).ok).toBe(false);
  });
});
