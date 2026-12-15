import { briefFolderPath, epicFolderPath, isBriefFolderPath } from './brief-folders';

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
