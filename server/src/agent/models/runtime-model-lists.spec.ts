import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { warmModelLists } from './runtime-model-lists';
import { memoryStoredModels } from './stored-models.spec-helpers';

const LIST = 'grok-4.7 - Grok 4.7\ngrok-4.7-high - Grok 4.7 High\n';

describe('runtime model lists', () => {
  afterEach(() => runtimeFor('cursor').useModelList(''));

  it('hands the stored list to its runtime even when no env agent names a level', async () => {
    const { stored } = memoryStoredModels(new FakeClock());
    await stored.saveModelList('cursor', LIST);
    runtimeFor('cursor').useModelList('');
    await warmModelLists(testEnv({ AGENTS_PLAN: 'cursor:grok-4.7' }), stored);
    expect(runtimeFor('cursor').efforts('grok-4.7')).toEqual(['high']);
  });

  it('fails with the runtime and the reason when the env names it and no list is stored', async () => {
    const { stored } = memoryStoredModels(new FakeClock());
    await expect(
      warmModelLists(testEnv({ AGENTS_PLAN: 'cursor:grok-4.7:high', CURSOR_API_KEY: 'key' }), stored),
    ).rejects.toThrow(/agents of cursor run at a level.*no model list is stored/);
    await expect(
      warmModelLists(testEnv({ AGENTS_PLAN: 'cursor:grok-4.7', CURSOR_API_KEY: 'key' }), stored),
    ).rejects.toThrow(/cursor/);
  });

  it('starts with no stored list for a runtime whose key the env does not hold, as the key may be only in Connections', async () => {
    const { stored } = memoryStoredModels(new FakeClock());
    await expect(
      warmModelLists(testEnv({ AGENTS_PLAN: 'cursor:grok-4.7:high', CURSOR_API_KEY: '' }), stored),
    ).resolves.toBeUndefined();
  });

  it('needs no list for a runtime that has none', async () => {
    const { stored } = memoryStoredModels(new FakeClock());
    const env = testEnv({
      AGENTS_PLAN: 'claude:claude-opus-5-5:high',
      AGENTS_IMPLEMENT: 'claude:claude-sonnet-5-5:high',
      AGENTS_REVIEW: 'claude:claude-opus-5-5:high',
    });
    await expect(warmModelLists(env, stored)).resolves.toBeUndefined();
  });
});
