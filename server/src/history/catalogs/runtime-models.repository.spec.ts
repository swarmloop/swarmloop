import { repositoryDatabase } from '../repository.spec-helpers';
import { RuntimeModelsRepository } from './runtime-models.repository';

describe('RuntimeModelsRepository', () => {
  it('has no row before a try', async () => {
    const db = await repositoryDatabase();
    try {
      expect(await db.app.get(RuntimeModelsRepository).find('cursor')).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('a clean try stores the pieces and sets refreshed_at; a failed one keeps the old prices and sets tried_at only', async () => {
    const db = await repositoryDatabase();
    try {
      const models = db.app.get(RuntimeModelsRepository);
      await models.saveTry(
        'cursor',
        { prices: '{"a":1}', modelList: 'a\nb', failure: null },
        '2026-12-01T00:00:00.000Z',
      );
      expect(await models.find('cursor')).toEqual({
        runtime: 'cursor',
        prices: '{"a":1}',
        contexts: '{}',
        modelList: 'a\nb',
        refreshedAt: '2026-12-01T00:00:00.000Z',
        triedAt: '2026-12-01T00:00:00.000Z',
        failure: null,
      });
      await models.saveTry('cursor', { failure: 'page down' }, '2026-12-02T00:00:00.000Z');
      expect(await models.find('cursor')).toEqual({
        runtime: 'cursor',
        prices: '{"a":1}',
        contexts: '{}',
        modelList: 'a\nb',
        refreshedAt: '2026-12-01T00:00:00.000Z',
        triedAt: '2026-12-02T00:00:00.000Z',
        failure: 'page down',
      });
    } finally {
      await db.close();
    }
  });

  it('a try with contexts stores them, and a later try without contexts keeps them', async () => {
    const db = await repositoryDatabase();
    try {
      const models = db.app.get(RuntimeModelsRepository);
      const contexts = '{"claude-opus-5.6":1000000}';
      await models.saveTry('claude', { contexts, failure: null }, '2026-12-01T00:00:00.000Z');
      expect((await models.find('claude'))?.contexts).toBe(contexts);
      await models.saveTry('claude', { failure: 'page down' }, '2026-12-02T00:00:00.000Z');
      expect((await models.find('claude'))?.contexts).toBe(contexts);
    } finally {
      await db.close();
    }
  });

  it('saveModelList stores the text and lists every row', async () => {
    const db = await repositoryDatabase();
    try {
      const models = db.app.get(RuntimeModelsRepository);
      await models.saveModelList('codex', 'gpt', '2026-12-03T00:00:00.000Z');
      await models.saveTry('claude', { failure: null }, '2026-12-03T00:00:00.000Z');
      expect((await models.find('codex'))?.modelList).toBe('gpt');
      expect((await models.all()).map((row) => row.runtime)).toEqual(['claude', 'codex']);
    } finally {
      await db.close();
    }
  });
});
