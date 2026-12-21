import { completePlan } from '../../../agent-result/definitions/plan/plan';
import type { TaskLimits } from '../../plan/tasks';
import { mechanismErrors, planErrors, type MechanismName } from './plan-errors';

const LISTED: MechanismName[] = [{ name: 'backlog' }, { name: 'cache', new: true }];
const LIMITS: TaskLimits = { maySplit: true, maxTasks: 10 };
const CONTRACT = [{ id: 'api', text: 'one rule', owner: 'a' }];
const ITEM = 'add it - files: src/a.ts - proof: a.spec.ts';
const CACHE_ITEM = 'add the cache - files: src/cache.ts - proof: cache.spec.ts';
const ARCHITECTURE_ITEM = 'add the cache - files: ARCHITECTURE.md, src/cache.ts - proof: cache.spec.ts';
const TASK = {
  id: 'a',
  title: 'Add it',
  depends: [],
  files: ['src/a.ts'],
  proof: 'a.spec.ts',
  description: 'Adds it.',
};

describe('mechanism check on a checklist', () => {
  it('refuses an item that names no mechanism, and names the item and the listed names', () => {
    const value = completePlan({ summary: ['why'], plan: [ITEM], mechanism: [] });
    expect(mechanismErrors(value, LISTED)).toEqual([
      expect.stringMatching(/^plan item 1 names no mechanism.*backlog, cache$/),
    ]);
  });

  it('refuses an item that names a mechanism the list does not have', () => {
    const value = completePlan({ summary: ['why'], plan: [ITEM], mechanism: ['payments'] });
    expect(mechanismErrors(value, LISTED)).toEqual([
      expect.stringMatching(
        /^plan item 1 names "payments", which the Mechanisms section does not list: backlog, cache$/,
      ),
    ]);
  });

  it('accepts an item that names a listed mechanism', () => {
    const value = completePlan({ summary: ['why'], plan: [ITEM], mechanism: ['backlog'] });
    expect(mechanismErrors(value, LISTED)).toEqual([]);
  });

  it('refuses a new mechanism whose items list no architecture file, and names it', () => {
    const value = completePlan({ summary: ['why'], plan: [CACHE_ITEM], mechanism: ['cache'] });
    expect(mechanismErrors(value, LISTED)).toEqual([expect.stringContaining('mechanism "cache" is new')]);
  });

  it('accepts a new mechanism whose item lists ARCHITECTURE.md or a file under architecture/', () => {
    const named = completePlan({ summary: ['why'], plan: [ARCHITECTURE_ITEM], mechanism: ['cache'] });
    expect(mechanismErrors(named, LISTED)).toEqual([]);
    const folder = completePlan({
      summary: ['why'],
      plan: ['add the cache - files: architecture/cache.md - proof: cache.spec.ts'],
      mechanism: ['cache'],
    });
    expect(mechanismErrors(folder, LISTED)).toEqual([]);
  });

  it('does not refuse a new mechanism that no item names', () => {
    const value = completePlan({ summary: ['why'], plan: [ITEM], mechanism: ['backlog'] });
    expect(mechanismErrors(value, LISTED)).toEqual([]);
  });
});

describe('mechanism check on a split', () => {
  it('refuses a task that names no mechanism, by its id', () => {
    const value = completePlan({ summary: [], contract: CONTRACT, tasks: [{ ...TASK, mechanisms: [] }] });
    expect(mechanismErrors(value, LISTED)).toEqual([expect.stringMatching(/^task a names no mechanism/)]);
  });

  it('refuses a task that names an unlisted mechanism', () => {
    const value = completePlan({
      summary: [],
      contract: CONTRACT,
      tasks: [{ ...TASK, mechanisms: ['payments'] }],
    });
    expect(mechanismErrors(value, LISTED)).toEqual([expect.stringContaining('task a names "payments"')]);
  });

  it('refuses a new mechanism whose tasks list no architecture file', () => {
    const value = completePlan({
      summary: [],
      contract: CONTRACT,
      tasks: [{ ...TASK, mechanisms: ['cache'] }],
    });
    expect(mechanismErrors(value, LISTED)).toEqual([expect.stringContaining('mechanism "cache" is new')]);
    const architecture = completePlan({
      summary: [],
      contract: CONTRACT,
      tasks: [{ ...TASK, mechanisms: ['cache'], files: ['src/a.ts', 'architecture/cache.md'] }],
    });
    expect(mechanismErrors(architecture, LISTED)).toEqual([]);
  });
});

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
    expect(mechanismErrors(value, [])).toEqual([]);
  });
});
