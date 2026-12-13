import { memoryStoredModels, seedPrices } from '../../agent/models/stored-models.spec-helpers';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import type { RunEntity } from '../../history/entities';
import { AttemptStream } from './attempt-stream';

/** One model request of a Claude launch: a million tokens in and a million out. */
const OUTPUT = `${JSON.stringify({
  type: 'assistant',
  message: { id: 'msg_1', model: 'm', usage: { input_tokens: 1_000_000, output_tokens: 1_000_000 } },
})}\n`;

describe('AttemptStream', () => {
  afterEach(() => jest.restoreAllMocks());

  it('prices the requests of an attempt from the stored table and never fetches a price page', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network'));
    const { stored, rows } = memoryStoredModels(new FakeClock());
    seedPrices(rows, 'claude', {
      m: {
        inputPerMillion: 1,
        outputPerMillion: 2,
        cacheReadPerMillion: 0,
        cacheWritePerMillion: 0,
        cacheWrite5mPerMillion: null,
        cacheWrite1hPerMillion: null,
      },
    });
    const config = new AppConfig(testEnv({ ANTHROPIC_API_KEY: 'k', AGENTS_IMPLEMENT: 'claude:m' }));
    const run = { key: 'run1', currentStep: 'implement', activeAttempt: 'a1' } as RunEntity;
    const [found] = await new AttemptStream(config, stored).read(run, async () => OUTPUT);
    expect(found.agent).toMatchObject({ runtime: 'claude', model: 'm' });
    expect(found.requests.map((request) => request.usd)).toEqual([3]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
