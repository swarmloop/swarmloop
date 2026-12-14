import { filesOverlap, isDoc, sharedFiles } from './file-overlap';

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

describe('isDoc', () => {
  it('covers a file under a folder entry', () => {
    expect(isDoc('docs/a/b.md', ['docs/'])).toBe(true);
    expect(isDoc('docs/a/b.md', ['docs'])).toBe(true);
  });

  it('covers an equal entry, with or without a trailing slash', () => {
    expect(isDoc('README.md', ['README.md'])).toBe(true);
    expect(isDoc('docs/', ['docs'])).toBe(true);
    expect(isDoc('docs', ['docs/'])).toBe(true);
  });

  it('covers a folder entry that is itself under a docs entry', () => {
    expect(isDoc('docs/guide/', ['docs/'])).toBe(true);
  });

  it('does not cover a sibling that shares the prefix, nor a folder above a docs entry', () => {
    expect(isDoc('docs2/x.md', ['docs/'])).toBe(false);
    expect(isDoc('docs', ['docs/guide/'])).toBe(false);
  });
});

describe('sharedFiles', () => {
  it('names the narrower entry of each overlapping pair, once, in the order of the left list', () => {
    expect(
      sharedFiles(
        ['server/src/api/', 'docs/x.md', 'server/src/api/x.ts'],
        ['server/src/api/x.ts', 'docs/', 'server/src/api/'],
        [],
      ),
    ).toEqual(['server/src/api/x.ts', 'server/src/api/', 'docs/x.md']);
  });

  it('is empty when nothing overlaps', () => {
    expect(sharedFiles(['server/src/agent'], ['server/src/agents/x.ts'], [])).toEqual([]);
  });

  it('is empty when only a doc overlaps', () => {
    expect(sharedFiles(['docs/x.md'], ['docs/x.md'], ['docs/'])).toEqual([]);
  });

  it('names only the code file when a doc and a code file overlap', () => {
    expect(sharedFiles(['docs/x.md', 'a.ts'], ['a.ts', 'docs/x.md'], ['docs/'])).toEqual(['a.ts']);
  });

  it('ties a doc as before when the docs list is empty', () => {
    expect(sharedFiles(['docs/x.md'], ['docs/x.md'], [])).toEqual(['docs/x.md']);
  });
});
