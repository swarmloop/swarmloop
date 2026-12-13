import { repositoryDatabase } from '../repository.spec-helpers';
import { RemoteListsRepository } from './remote-lists.repository';

describe('RemoteListsRepository', () => {
  it('a stored failure keeps the old list and a later list clears the failure', async () => {
    const db = await repositoryDatabase();
    try {
      const lists = db.app.get(RemoteListsRepository);
      expect(await lists.find('', 'gitlab')).toBeNull();
      await lists.saveList('', 'gitlab', { repositories: '[{"name":"a"}]', owners: '[]' }, '2026-12-01T00:00:00.000Z');
      await lists.saveFailure('', 'gitlab', 'host down', '2026-12-02T00:00:00.000Z');
      expect(await lists.find('', 'gitlab')).toEqual({
        host: 'gitlab',
        login: '',
        repositories: '[{"name":"a"}]',
        owners: '[]',
        refreshedAt: '2026-12-01T00:00:00.000Z',
        triedAt: '2026-12-02T00:00:00.000Z',
        failure: 'host down',
      });
      await lists.saveList('', 'gitlab', { repositories: '[]', owners: '[]' }, '2026-12-03T00:00:00.000Z');
      expect((await lists.find('', 'gitlab'))?.failure).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('addRepository appends to the stored list and creates the row when there is none', async () => {
    const db = await repositoryDatabase();
    try {
      const lists = db.app.get(RemoteListsRepository);
      await lists.addRepository('ann', 'gitlab', { name: 'a' });
      await lists.addRepository('ann', 'gitlab', { name: 'b' });
      expect(JSON.parse((await lists.find('ann', 'gitlab'))!.repositories)).toEqual([{ name: 'a' }, { name: 'b' }]);
      expect(await lists.find('', 'gitlab')).toBeNull();
    } finally {
      await db.close();
    }
  });
});
