import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { RuntimeModelsRepository } from '../../history/catalogs/runtime-models.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { StoredModels } from './stored-models';
import { memoryStoredModels, seedContexts, seedPrices } from './stored-models.spec-helpers';

const PRICES = JSON.stringify({
  'grok-4.7': {
    inputPerMillion: 2,
    outputPerMillion: 6,
    cacheReadPerMillion: null,
    cacheWritePerMillion: null,
    cacheWrite5mPerMillion: null,
    cacheWrite1hPerMillion: null,
  },
});

describe('StoredModels', () => {
  afterEach(() => runtimeFor('cursor').useModelList(''));

  it('gives prices from the row with the declared cache rates, and nothing for a runtime with no row', async () => {
    const db = await repositoryDatabase();
    try {
      const stored = new StoredModels(db.app.get(RuntimeModelsRepository), new FakeClock());
      expect(await stored.prices('cursor')).toEqual({});
      expect(await stored.modelList('cursor')).toBe('');
      await db.app.get(RuntimeModelsRepository).saveTry('cursor', { prices: PRICES, failure: null }, 'x');
      const prices = await stored.prices('cursor');
      expect(Object.keys(prices)).toEqual(['grok-4.7']);
      expect(prices['grok-4.7']).toMatchObject({ inputPerMillion: 2, outputPerMillion: 6 });
    } finally {
      await db.close();
    }
  });

  it('keeps the cache rates a seeded row lacks null, to be priced at the input rate', async () => {
    const { stored, rows } = memoryStoredModels(new FakeClock());
    const bare = { inputPerMillion: 4, outputPerMillion: 20, cacheReadPerMillion: null, cacheWritePerMillion: null };
    seedPrices(rows, 'claude', {
      'claude-opus-5.5': { ...bare, cacheWrite5mPerMillion: null, cacheWrite1hPerMillion: null },
    });
    expect((await stored.prices('claude'))['claude-opus-5.5']).toMatchObject({
      cacheReadPerMillion: null,
      cacheWritePerMillion: null,
    });
  });

  it('gives the context window of a model as its price is matched, and null for an unknown model or runtime', async () => {
    const { stored, rows } = memoryStoredModels(new FakeClock());
    seedContexts(rows, 'claude', { 'claude-opus-5.6': 1_000_000 });
    expect(await stored.contextTokens('claude', 'claude-opus-5-6')).toBe(1_000_000);
    expect(await stored.contextTokens('claude', 'claude-unknown')).toBeNull();
    expect(await stored.contextTokens('codex', 'claude-opus-5-6')).toBeNull();
  });

  it('stores a model list and gives its levels to the runtime', async () => {
    const db = await repositoryDatabase();
    try {
      const clock = new FakeClock();
      const stored = new StoredModels(db.app.get(RuntimeModelsRepository), clock);
      await stored.saveModelList('cursor', 'grok-4.7 - Grok 4.7\ngrok-4.7-high - Grok 4.7 High\n');
      expect(await stored.modelList('cursor')).toContain('grok-4.7-high');
      expect((await db.app.get(RuntimeModelsRepository).find('cursor'))?.refreshedAt).toBe(clock.iso());
      expect(runtimeFor('cursor').efforts('grok-4.7')).toEqual(['high']);
    } finally {
      await db.close();
    }
  });
});
