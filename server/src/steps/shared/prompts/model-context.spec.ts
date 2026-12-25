import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { memoryStoredModels, seedContexts } from '../../../agent/models/stored-models.spec-helpers';
import { modelContextTokens } from './model-context';

function seededModels() {
  const { stored, rows } = memoryStoredModels(new FakeClock());
  seedContexts(rows, 'claude', { 'claude-opus-5-5': 1_000_000 });
  return stored;
}

describe('modelContextTokens', () => {
  it('gives the stored context window of a known model', async () => {
    expect(await modelContextTokens(seededModels(), 'claude', 'claude-opus-5-5')).toBe(1_000_000);
  });

  it('gives null for an unknown model', async () => {
    expect(await modelContextTokens(seededModels(), 'claude', 'claude-unknown')).toBeNull();
  });

  it('gives null for a null runtime and for a runtime it does not know', async () => {
    expect(await modelContextTokens(seededModels(), null, 'claude-opus-5-5')).toBeNull();
    expect(await modelContextTokens(seededModels(), 'other', 'claude-opus-5-5')).toBeNull();
  });
});
