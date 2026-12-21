import { completePlan } from '../../../../agent-result/definitions/plan/plan';
import type { TaskLimits } from '../../../plan/tasks';
import { mechanismErrors, type MechanismName } from './mechanism-errors';
import { planErrors } from './plan-errors';

const LISTED: MechanismName[] = [{ name: 'backlog' }, { name: 'cache', new: true }];
const LIMITS: TaskLimits = { maySplit: true, maxTasks: 10 };
const ITEM = 'add it - files: src/a.ts - proof: a.spec.ts';

describe('planErrors with the mechanism list', () => {
  it('returns the lines of mechanismErrors on top of the lines of the three-argument call', () => {
    const value = completePlan({ summary: ['why'], plan: [ITEM], mechanism: ['payments'] });
    const lines = planErrors(value, LIMITS, false, LISTED);
    expect(lines).toEqual(mechanismErrors(value, LISTED));
    expect(lines).toHaveLength(1);
    expect(planErrors(value, LIMITS, false)).toEqual([]);
  });

  it('refuses nothing for an empty list', () => {
    const value = completePlan({ summary: ['why'], plan: [ITEM] });
    expect(planErrors(value, LIMITS, false, [])).toEqual([]);
  });
});
