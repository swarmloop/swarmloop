import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { SAMPLE_MS } from '../../../core/runtime/awake-time';
import type { SampleDraft } from '../../../history/visits/visit';
import { rendererSamples } from './renderer-samples';

function fakes(container: string | null = 'swarmloop-renderer-1') {
  const stats = jest.fn().mockResolvedValue({ cpuPercent: 150, rssBytes: 2048 });
  const sandbox = { stats, rendererContainer: jest.fn().mockResolvedValue(container ?? undefined) };
  return { stats, deps: { sandbox, clock: new FakeClock() } };
}

describe('rendererSamples', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('takes a sample at once and one every SAMPLE_MS under the renderer source of the command', async () => {
    const { deps } = fakes();
    const samples: SampleDraft[] = [];
    const stop = await rendererSamples(deps, samples, 2);
    await jest.advanceTimersByTimeAsync(0);
    expect(samples).toEqual([
      { sampledAt: '2026-01-01T00:00:00.000Z', source: 'renderer:2', cpuPercent: 150, rssBytes: 2048 },
    ]);
    await jest.advanceTimersByTimeAsync(SAMPLE_MS);
    expect(samples.map((sample) => sample.source)).toEqual(['renderer:2', 'renderer:2']);
    stop();
  });

  it('takes no sample once stopped, and drops a sample that was still being taken', async () => {
    const { stats, deps } = fakes();
    let answer: (value: { cpuPercent: number; rssBytes: number }) => void = () => undefined;
    stats.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const samples: SampleDraft[] = [];
    const stop = await rendererSamples(deps, samples, 0);
    stop();
    answer({ cpuPercent: 99, rssBytes: 1 });
    await jest.advanceTimersByTimeAsync(SAMPLE_MS * 3);
    expect(samples).toEqual([]);
  });

  it('samples nothing and stops safely when there is no renderer container', async () => {
    const { deps } = fakes(null);
    const samples: SampleDraft[] = [];
    const stop = await rendererSamples(deps, samples, 0);
    await jest.advanceTimersByTimeAsync(SAMPLE_MS * 2);
    expect(() => stop()).not.toThrow();
    expect(samples).toEqual([]);
  });
});
