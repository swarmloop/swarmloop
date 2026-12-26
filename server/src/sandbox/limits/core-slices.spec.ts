import { agentSliceSize, coreListText, CoreTurns, takeCores } from './core-slices';

describe('take cores', () => {
  it('gives eight one-core takes on 8 CPUs the cores 0 to 7, and a ninth none', () => {
    const taken = new Set<number>();
    for (let core = 0; core < 8; core += 1) {
      expect(takeCores(8, taken, 1)).toEqual([core]);
      taken.add(core);
    }
    expect(takeCores(8, taken, 1)).toBeUndefined();
  });

  it('gives a take of 4 only when 4 are free, from the lowest free cores', () => {
    expect(takeCores(8, new Set([0, 1, 2, 3, 4]), 4)).toBeUndefined();
    expect(takeCores(8, new Set([1, 3, 4, 5]), 4)).toEqual([0, 2, 6, 7]);
  });

  it('gives all the cores for a take of more than Docker has, and only when none is taken', () => {
    expect(takeCores(8, new Set(), 12)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(takeCores(8, new Set([5]), 12)).toBeUndefined();
  });
});

describe('core list text', () => {
  it.each([
    [[0, 1, 2, 3], '0-3'],
    [[6], '6'],
    [[0, 1, 4], '0-1,4'],
    [[7, 0], '0,7'],
    [[2, 3, 5, 6, 7], '2-3,5-7'],
  ])('writes %j as %s', (cores, text) => {
    expect(coreListText({ cores })).toBe(text);
  });
});

describe('agent slice size', () => {
  it.each([
    [8, 3, 4],
    [8, 1, 8],
    [16, 3, 5],
    [12, 2, 6],
    [4, 3, 4],
    [2, 3, 2],
    [1, 3, 1],
    [8, Infinity, 4],
    [12, Infinity, 4],
    [16, Infinity, 4],
    [2, Infinity, 2],
  ])('gives %i cores and CHECKS_PARALLEL %s slices of %i cores', (cpus, parallel, size) => {
    expect(agentSliceSize(cpus, parallel)).toBe(size);
  });
});

describe('core turns', () => {
  const launch = { project: { shell: 'npm ci' } } as never;

  it('gives each container the next slice, in turns over all the cores', () => {
    const turns = new CoreTurns();
    const slices = [0, 1, 2].map(() => turns.sliceFor({ cpus: 8 }, 4, new Set(), launch)?.cores);
    expect(slices).toEqual([
      [0, 1, 2, 3],
      [4, 5, 6, 7],
      [0, 1, 2, 3],
    ]);
  });

  it('skips the held cores, and wraps round the cores left', () => {
    const turns = new CoreTurns();
    const held = new Set([4, 5]);
    const slices = [0, 1].map(() => turns.sliceFor({ cpus: 8 }, 4, held, launch)?.cores);
    expect(slices).toEqual([
      [0, 1, 2, 3],
      [6, 7, 0, 1],
    ]);
  });

  it('uses all the cores when every core is held', () => {
    const all = new Set([0, 1, 2, 3]);
    expect(new CoreTurns().sliceFor({ cpus: 4 }, 2, all, launch)?.cores).toEqual([0, 1]);
  });

  it('gives no slice to a launch outside a project image, with unknown cores, or for a check', () => {
    const turns = new CoreTurns();
    expect(turns.sliceFor({ cpus: 8 }, 4, new Set(), {})).toBeUndefined();
    expect(turns.sliceFor(undefined, 4, new Set(), launch)).toBeUndefined();
    expect(turns.sliceFor({ cpus: 8 }, 4, new Set(), { ...(launch as object), checkPlace: 1 })).toBeUndefined();
  });
});
