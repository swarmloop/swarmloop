import { filesOverlap, sharedFiles } from './file-overlap';

describe('filesOverlap', () => {
  it('overlaps equal entries, with or without one trailing slash', () => {
    expect(filesOverlap('server/src/a.ts', 'server/src/a.ts')).toBe(true);
    expect(filesOverlap('server/src/agent', 'server/src/agent/')).toBe(true);
  });

  it('overlaps a folder, with or without a trailing slash, and a file under it, in either order', () => {
    expect(filesOverlap('server/src/agent', 'server/src/agent/launch/launch.ts')).toBe(true);
    expect(filesOverlap('server/src/agent/', 'server/src/agent/launch/launch.ts')).toBe(true);
    expect(filesOverlap('server/src/agent/launch/launch.ts', 'server/src/agent')).toBe(true);
    expect(filesOverlap('server/src/agent/launch/launch.ts', 'server/src/agent/')).toBe(true);
  });

  it('does not overlap a folder and a sibling that shares its prefix, nor two different files', () => {
    expect(filesOverlap('server/src/agent', 'server/src/agents/x.ts')).toBe(false);
    expect(filesOverlap('server/src/agent/', 'server/src/agents/')).toBe(false);
    expect(filesOverlap('server/src/a.ts', 'server/src/b.ts')).toBe(false);
  });
});

describe('sharedFiles', () => {
  it('names the narrower entry of each overlapping pair, once, in the order of the left list', () => {
    expect(
      sharedFiles(
        ['server/src/api/', 'docs/x.md', 'server/src/api/x.ts'],
        ['server/src/api/x.ts', 'docs/', 'server/src/api/'],
      ),
    ).toEqual(['server/src/api/x.ts', 'server/src/api/', 'docs/x.md']);
  });

  it('is empty when nothing overlaps', () => {
    expect(sharedFiles(['server/src/agent'], ['server/src/agents/x.ts'])).toEqual([]);
  });
});
