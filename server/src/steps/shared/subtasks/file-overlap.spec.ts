import { filesOverlap, isDoc, listsFile, sameFile, sharedFiles, type DocsLists } from './file-overlap';

/** The files of a task, with the repositories it names (none for a part). */
const task = (files: string[], repositories?: string[]) => ({ files, repositories });

/** The docs lists of the named repositories. */
const lists = (lists: Record<string, string[]>): DocsLists => new Map(Object.entries(lists));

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

describe('sameFile', () => {
  it('reads a file of the one repository of the run with or without its name in front', () => {
    expect(sameFile('web/a.ts', 'a.ts', ['web'])).toBe(true);
    expect(sameFile('a.ts', 'web/a.ts', ['web'])).toBe(true);
  });

  it('reads an entry as written when the run has several repositories', () => {
    expect(sameFile('web/a.ts', 'web/a.ts', ['web', 'api'])).toBe(true);
    expect(sameFile('web/a.ts', 'api/a.ts', ['web', 'api'])).toBe(false);
  });

  it('reads an entry that names no repository under each repository when the run has several', () => {
    expect(sameFile('web/a.ts', 'a.ts', ['web', 'api'])).toBe(true);
    expect(sameFile('a.ts', 'api/a.ts', ['web', 'api'])).toBe(true);
    expect(sameFile('web/server/x.ts', 'server/x.ts', ['web', 'api'])).toBe(true);
    expect(sameFile('api/a.ts', 'web/a.ts', ['web', 'api'])).toBe(false);
  });
});

describe('listsFile', () => {
  it('covers a file as sameFile does when the run has one repository', () => {
    expect(listsFile(['web/a.ts'], 'a.ts', ['web'])).toBe(true);
    expect(listsFile(['a.ts'], 'web/a.ts', ['web'])).toBe(true);
    expect(listsFile(['b.ts'], 'a.ts', ['web'])).toBe(false);
  });

  it('covers a file that names its repository by itself or by the unnamed entry, when the run has several', () => {
    expect(listsFile(['web/a.ts'], 'web/a.ts', ['web', 'api'])).toBe(true);
    expect(listsFile(['a.ts'], 'web/a.ts', ['web', 'api'])).toBe(true);
    expect(listsFile(['api/a.ts'], 'web/a.ts', ['web', 'api'])).toBe(false);
  });

  it('covers an unnamed file when the list holds it unnamed or names it under every repository, when the run has several', () => {
    expect(listsFile(['a.ts'], 'a.ts', ['web', 'api'])).toBe(true);
    expect(listsFile(['web/a.ts', 'api/a.ts'], 'a.ts', ['web', 'api'])).toBe(true);
    expect(listsFile(['web/a.ts'], 'a.ts', ['web', 'api'])).toBe(false);
  });

  it('covers an entry as written when the run has no repository', () => {
    expect(listsFile(['a.ts'], 'a.ts', [])).toBe(true);
    expect(listsFile(['web/a.ts'], 'a.ts', [])).toBe(false);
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
  const empty: DocsLists = new Map();

  it('names the narrower entry of each overlapping pair, once, in the order of the left list', () => {
    expect(
      sharedFiles(
        task(['server/src/api/', 'docs/x.md', 'server/src/api/x.ts']),
        task(['server/src/api/x.ts', 'docs/', 'server/src/api/']),
        empty,
      ),
    ).toEqual(['server/src/api/x.ts', 'server/src/api/', 'docs/x.md']);
  });

  it('is empty when nothing overlaps', () => {
    expect(sharedFiles(task(['server/src/agent']), task(['server/src/agents/x.ts']), empty)).toEqual([]);
  });

  it('is empty when only a doc overlaps', () => {
    expect(sharedFiles(task(['docs/x.md']), task(['docs/x.md']), lists({ web: ['docs/'] }))).toEqual([]);
  });

  it('names only the code file when a doc and a code file overlap', () => {
    expect(sharedFiles(task(['docs/x.md', 'a.ts']), task(['a.ts', 'docs/x.md']), lists({ web: ['docs/'] }))).toEqual([
      'a.ts',
    ]);
  });

  it('ties a doc as before when the docs list is empty', () => {
    expect(sharedFiles(task(['docs/x.md']), task(['docs/x.md']), lists({ web: [] }))).toEqual(['docs/x.md']);
  });

  it('ties the same file named in two repositories only when both name it in one', () => {
    const docs = lists({ web: [], api: [] });
    expect(sharedFiles(task(['web/README.md']), task(['api/README.md']), docs)).toEqual([]);
    expect(sharedFiles(task(['web/README.md']), task(['web/README.md']), docs)).toEqual(['web/README.md']);
  });

  it('ties a task of both repositories against a task of each with a named and an unnamed entry', () => {
    const docs = lists({ web: [], api: [] });
    const both = task(['web/README.md', 'README.md'], ['web', 'api']);
    const web = task(['README.md'], ['web']);
    const api = task(['README.md'], ['api']);
    expect(sharedFiles(both, web, docs)).toEqual(['web/README.md', 'README.md']);
    expect(sharedFiles(both, api, docs)).toEqual(['README.md']);
    expect(sharedFiles(web, both, docs)).toEqual(['README.md']);
    expect(sharedFiles(web, api, docs)).toEqual([]);
  });

  it('ties a folder entry and a repository-name entry only inside their repository', () => {
    const docs = lists({ web: [], api: [] });
    expect(sharedFiles(task(['web/server/']), task(['web/server/x.ts']), docs)).toEqual(['web/server/x.ts']);
    expect(sharedFiles(task(['web']), task(['web/server/x.ts']), docs)).toEqual(['web/server/x.ts']);
    expect(sharedFiles(task(['web']), task(['api/server/x.ts']), docs)).toEqual([]);
  });

  it('ties a file that is a doc of one repository and no doc of another', () => {
    const docs = lists({ web: ['docs/'], api: [] });
    expect(sharedFiles(task(['docs/x.md'], ['web']), task(['docs/x.md'], ['web']), docs)).toEqual([]);
    expect(sharedFiles(task(['docs/x.md'], ['api']), task(['docs/x.md'], ['api']), docs)).toEqual(['docs/x.md']);
    expect(sharedFiles(task(['docs/x.md']), task(['docs/x.md']), docs)).toEqual(['docs/x.md']);
  });

  it('reads an entry that starts with the name of the one repository both as written and as the bare file', () => {
    const docs = lists({ web: ['docs/'] });
    expect(sharedFiles(task(['web/x.ts']), task(['x.ts']), docs)).toEqual(['web/x.ts']);
    expect(sharedFiles(task(['x.ts']), task(['web/x.ts']), docs)).toEqual(['x.ts']);
    expect(sharedFiles(task(['web/docs/x.md']), task(['web/docs/x.md']), docs)).toEqual([]);
  });

  it('ties the folder named like the one repository with a file under it, with or without its slash', () => {
    const docs = lists({ web: [] });
    expect(sharedFiles(task(['web']), task(['web/x.ts']), docs)).toEqual(['web/x.ts']);
    expect(sharedFiles(task(['web/']), task(['web/x.ts']), docs)).toEqual(['web/x.ts']);
    expect(sharedFiles(task(['web/']), task(['x.ts']), docs)).toEqual([]);
  });

  it('ties nothing for a doc under a folder named like the one repository, with or without its name in front', () => {
    const docs = lists({ docs: ['docs/'] });
    expect(sharedFiles(task(['docs/guide.md']), task(['docs/guide.md']), docs)).toEqual([]);
    expect(sharedFiles(task(['docs/guide.md']), task(['docs/docs/guide.md']), docs)).toEqual([]);
  });

  it('compares entries as written when the map is empty', () => {
    expect(sharedFiles(task(['web/x.ts']), task(['web/x.ts']), empty)).toEqual(['web/x.ts']);
    expect(sharedFiles(task(['web/x.ts']), task(['x.ts']), empty)).toEqual([]);
  });
});
