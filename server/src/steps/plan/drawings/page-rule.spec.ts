import { addsScreens } from './page-rule';

const TASK = { id: 'a', title: 'Add it', depends: [], files: ['a.ts'], proof: 'a.spec.ts', description: 'Adds it.' };

describe('addsScreens', () => {
  it('is true when a plan item lists the environment file among its files', () => {
    expect(
      addsScreens({ plan: ['add the screens - files: .swarmloop.json, a.ts - proof: a.spec.ts'], tasks: [] }, []),
    ).toBe(true);
  });

  it('is false when the plan items list only other files', () => {
    expect(
      addsScreens({ plan: ['add it - files: a.ts, docs/.swarmloop.json - proof: a.spec.ts'], tasks: [] }, []),
    ).toBe(false);
  });

  it('is true when a split task lists the environment file, and false when none does', () => {
    const listed = { ...TASK, id: 'b', files: ['a.ts', '.swarmloop.json'] };
    expect(addsScreens({ plan: [], tasks: [TASK, listed] }, [])).toBe(true);
    expect(addsScreens({ plan: [], tasks: [TASK] }, [])).toBe(false);
  });

  it('is false for a similar name, and for a plan with no items and no tasks', () => {
    expect(addsScreens({ plan: [], tasks: [{ ...TASK, files: ['.swarmloop.json.bak'] }] }, [])).toBe(false);
    expect(addsScreens({ plan: [], tasks: [] }, [])).toBe(false);
  });

  it('is true for the manifest of a repository named in front of it, when the run has several', () => {
    const web = { ...TASK, files: ['web/.swarmloop.json'] };
    expect(addsScreens({ plan: [], tasks: [web] }, ['web', 'api'])).toBe(true);
    expect(addsScreens({ plan: [], tasks: [{ ...TASK, files: ['docs/.swarmloop.json'] }] }, ['web', 'api'])).toBe(
      false,
    );
  });

  it('is true for the bare manifest, which an entry without a repository names for each repository of several', () => {
    expect(addsScreens({ plan: [], tasks: [{ ...TASK, files: ['.swarmloop.json'] }] }, ['web', 'api'])).toBe(true);
  });

  it('is true for the manifest with or without the name of the one repository of the run', () => {
    expect(addsScreens({ plan: [], tasks: [{ ...TASK, files: ['web/.swarmloop.json'] }] }, ['web'])).toBe(true);
    expect(addsScreens({ plan: [], tasks: [{ ...TASK, files: ['.swarmloop.json'] }] }, ['web'])).toBe(true);
  });
});
