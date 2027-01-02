import { completePlan } from '../../../../agent-result/definitions/plan/plan';
import type { TaskLimits } from '../../../plan/tasks';
import { mechanismErrors, type MechanismName } from './mechanism-errors';
import { askPicturesErrors, planErrors } from './plan-errors';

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

  it('returns the line of the also check for a second place the plan leaves out', () => {
    const listed: MechanismName[] = [
      { name: 'backlog', owner: ['src/backlog.ts'], also: [{ file: 'src/other.ts', symbol: 'pick' }] },
    ];
    const value = completePlan({
      summary: ['why'],
      plan: ['add it - files: src/backlog.ts - proof: backlog.spec.ts'],
      mechanism: ['backlog'],
    });
    expect(planErrors(value, LIMITS, false, listed, [])).toEqual([
      expect.stringContaining('backlog has a second place, src/other.ts pick'),
    ]);
  });
});

const READ_ONLY_LINE = 'demo/src/a.ts: the repository demo is read only and the file cannot be changed';

describe('planErrors with the read-only repositories', () => {
  it('refuses a plan item and a split task that name a file of a read-only repository, with the reason', () => {
    const plan = completePlan({ summary: ['why'], plan: ['change it - files: demo/src/a.ts - proof: a.spec.ts'] });
    expect(planErrors(plan, LIMITS, false, [], ['demo', 'web'], ['demo'])).toEqual([READ_ONLY_LINE]);

    const split = completePlan({
      summary: ['why'],
      tasks: [
        {
          id: 'c',
          title: 'Task c',
          description: 'Do c.',
          depends: [],
          files: ['demo/src/a.ts'],
          proof: 'c.spec.ts',
          covers: [],
        },
      ],
    });
    expect(planErrors(split, LIMITS, false, [], ['demo', 'web'], ['demo'])).toContain(READ_ONLY_LINE);
  });

  it('passes a keep item that names the read-only file, and a plan item of a written repository', () => {
    const value = completePlan({
      summary: ['why'],
      plan: [
        'keep: the demo file - files: demo/src/a.ts - proof: a.spec.ts',
        'change it - files: web/src/a.ts - proof: a.spec.ts',
      ],
    });
    expect(planErrors(value, LIMITS, false, [], ['demo', 'web'], ['demo'])).toEqual([]);
  });

  it('passes a folder that shares its name with the read-only repository but is not one of its paths', () => {
    const value = completePlan({ summary: ['why'], plan: ['change it - files: src/demo/a.ts - proof: a.spec.ts'] });
    expect(planErrors(value, LIMITS, false, [], ['demo', 'web'], ['demo'])).toEqual([]);
  });
});

describe('askPicturesErrors', () => {
  it('refuses a filled askPictures when there is nothing to ask, and accepts it otherwise', () => {
    const asks = { askPictures: 'Here they are again.' };
    expect(askPicturesErrors(asks, true)).toEqual([expect.stringContaining('no picture to ask about')]);
    expect(askPicturesErrors(asks, false)).toEqual([]);
    expect(askPicturesErrors({ askPictures: '  ' }, true)).toEqual([]);
    expect(askPicturesErrors({}, true)).toEqual([]);
  });
});
