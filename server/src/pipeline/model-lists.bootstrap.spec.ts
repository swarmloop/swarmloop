import { assertAgents } from '../config/agents/agents';
import { testEnv } from '../config/env/env.spec-helpers';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { memoryStoredModels } from '../agent/models/stored-models.spec-helpers';
import { warmRuntimeModelLists } from './model-lists.bootstrap';

describe('warmRuntimeModelLists', () => {
  it('lets the start go on with no stored list when the shipped lists name an effort', async () => {
    const env = testEnv({
      AGENTS_PLAN: 'claude:claude-opus-5-5:high',
      AGENTS_IMPLEMENT: 'claude:claude-sonnet-5-5:high',
      AGENTS_REVIEW: 'claude:claude-opus-5-5:high',
    });
    await expect(warmRuntimeModelLists(env, memoryStoredModels(new FakeClock()).stored)).resolves.toBeUndefined();
    expect(() => assertAgents(env)).not.toThrow();
  });
});
