import { briefFolderPath, epicFolderPath, flakyLogFile, isBriefFolderPath } from './brief-folders';

describe('flakyLogFile', () => {
  it('names the file of a flaky test by the record and a file-safe form of the test name', () => {
    expect(flakyLogFile('server-test-seeds part 1 (seed 2)', 14)).toBe('flaky-14-server-test-seeds-part-1-seed-2.txt');
    expect(flakyLogFile('src/api/stats/push.spec.ts', 3)).toBe('flaky-3-src-api-stats-push-spec-ts.txt');
  });

  it('keeps two tests whose names read alike apart, and names a test with no letter or digit', () => {
    expect(flakyLogFile('unit (1)', 1)).not.toBe(flakyLogFile('unit-1', 2));
    expect(flakyLogFile('???', 5)).toBe('flaky-5-test.txt');
  });

  it('cuts a long name to a file name that never ends in a dash', () => {
    const name = flakyLogFile(`${'a'.repeat(59)} tail`, 8);
    expect(name).toBe(`flaky-8-${'a'.repeat(59)}.txt`);
  });
});

describe('brief folders', () => {
  it('names the folders of an epic under the brief, beside the run own', () => {
    expect(epicFolderPath('EPIC-1', 'attachments')).toBe('/work/brief/epics/EPIC-1/attachments');
    expect(epicFolderPath('EPIC-1', 'images')).toBe('/work/brief/epics/EPIC-1/images');
  });

  it.each([
    briefFolderPath('attachments'),
    briefFolderPath('images'),
    epicFolderPath('EPIC-1', 'attachments'),
    epicFolderPath('epic.a_b-2', 'images'),
  ])('accepts %s', (path) => {
    expect(isBriefFolderPath(path)).toBe(true);
  });

  it.each([
    '/work/brief',
    '/work/brief/other',
    '/work/brief/attachments/sub',
    '/work/brief/epics',
    '/work/brief/epics/EPIC-1',
    '/work/brief/epics/EPIC-1/other',
    '/work/brief/epics/EPIC-1/attachments/sub',
    '/work/brief/epics/../attachments',
    '/work/brief/epics/../images',
    '/work/brief/epics/a/b/images',
    '/work/brief/epics//images',
    '/work/brief/epics/bad key/images',
  ])('refuses %s', (path) => {
    expect(isBriefFolderPath(path)).toBe(false);
  });
});
