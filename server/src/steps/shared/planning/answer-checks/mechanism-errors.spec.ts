import { completePlan } from '../../../../agent-result/definitions/plan/plan';
import { alsoPlaceErrors, mechanismErrors, type MechanismName } from './mechanism-errors';

const LISTED: MechanismName[] = [{ name: 'backlog' }, { name: 'cache', new: true }];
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

  it('refuses nothing for an empty list', () => {
    const value = completePlan({ summary: ['why'], plan: [ITEM] });
    expect(mechanismErrors(value, [])).toEqual([]);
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

const ALSO_LISTED: MechanismName[] = [
  { name: 'backlog', owner: ['src/backlog.ts'], also: [{ file: 'src/other.ts', symbol: 'pick' }] },
];
const OWNER_ITEM = 'add it - files: src/backlog.ts - proof: backlog.spec.ts';
const JOINED_ITEM = 'add it - files: src/backlog.ts, src/other.ts - proof: backlog.spec.ts';

describe('also check on a checklist', () => {
  it('refuses a plan that lists only the owner, and names the second place', () => {
    const value = completePlan({ summary: ['why'], plan: [OWNER_ITEM], mechanism: ['backlog'] });
    expect(alsoPlaceErrors(value, ALSO_LISTED)).toEqual([
      expect.stringMatching(/^backlog has a second place, src\/other\.ts pick: join it/),
    ]);
  });

  it('accepts a plan whose item of the mechanism joins the second place', () => {
    const value = completePlan({ summary: ['why'], plan: [JOINED_ITEM], mechanism: ['backlog'] });
    expect(alsoPlaceErrors(value, ALSO_LISTED)).toEqual([]);
  });

  it('accepts a second place the plan lists in apart with why', () => {
    const value = completePlan({
      summary: ['why'],
      plan: [OWNER_ITEM],
      mechanism: ['backlog'],
      apart: [{ file: 'src/other.ts', why: 'it does another job' }],
    });
    expect(alsoPlaceErrors(value, ALSO_LISTED)).toEqual([]);
  });

  it('refuses a second place in an item that works in another mechanism', () => {
    const value = completePlan({ summary: ['why'], plan: [JOINED_ITEM], mechanism: ['cache'] });
    expect(alsoPlaceErrors(value, [...ALSO_LISTED, { name: 'cache' }])).toEqual([
      expect.stringContaining('backlog has a second place'),
    ]);
  });

  it('matches a file that carries its repository name', () => {
    const value = completePlan({
      summary: ['why'],
      plan: ['add it - files: app/src/backlog.ts, app/src/other.ts - proof: backlog.spec.ts'],
      mechanism: ['backlog'],
    });
    expect(alsoPlaceErrors(value, ALSO_LISTED, ['app', 'lib'])).toEqual([]);
  });

  it('asks nothing when the answer has no plan items and no tasks', () => {
    expect(alsoPlaceErrors(completePlan({ summary: [] }), ALSO_LISTED)).toEqual([]);
  });
});

describe('also check on a split', () => {
  const task = (id: string, files: string[]) => ({
    id,
    title: 'Add it',
    depends: [],
    files,
    proof: 'backlog.spec.ts',
    description: 'Adds it.',
    mechanisms: ['backlog'],
  });

  it('refuses a split that puts the owner and the second place in different tasks', () => {
    const value = completePlan({
      summary: [],
      contract: CONTRACT,
      tasks: [task('a', ['src/backlog.ts']), task('b', ['src/other.ts'])],
    });
    expect(alsoPlaceErrors(value, ALSO_LISTED)).toEqual([
      expect.stringContaining('a task that works in backlog and also holds a file of its owner'),
    ]);
  });

  it('accepts a split that holds the owner and the second place in one task', () => {
    const value = completePlan({
      summary: [],
      contract: CONTRACT,
      tasks: [task('a', ['src/backlog.ts', 'src/other.ts'])],
    });
    expect(alsoPlaceErrors(value, ALSO_LISTED)).toEqual([]);
  });
});
