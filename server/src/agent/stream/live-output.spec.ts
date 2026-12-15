import type { LiveLog } from '../../contract/views/live';
import type { LiveChange } from '../../live/change';
import type { LiveHub } from '../../live/live.hub';
import { AttemptLog } from './live-output';

const usage = { tokensIn: 3, tokensOut: 4, usd: 0.5 };

function liveHub(): { live: LiveHub; pushed: LiveLog[]; changed: LiveChange[] } {
  const pushed: LiveLog[] = [];
  const changed: LiveChange[] = [];
  const live = {
    changed: (change: LiveChange) => void changed.push(change),
    log: (entry: LiveLog) => void pushed.push(entry),
  };
  return { live: live as unknown as LiveHub, pushed, changed };
}

describe('AttemptLog', () => {
  afterEach(() => jest.useRealTimers());

  it('finishes an attempt with one ending line and returns its output', () => {
    const log = new AttemptLog('run-1', 'code-review-quality', () => usage);
    log.note('thinking\n');
    expect(log.finish('process exited 0')).toBe('thinking\nprocess exited 0\n');
  });

  it('pushes only samples and usage, never text, and sends each sample once', () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const { live, pushed, changed } = liveHub();
    const log = new AttemptLog('run-1', 'implement', () => usage, live);
    log.begin();
    expect(changed).toEqual([{ kind: 'agent', key: 'run-1', step: 'implement' }]);
    log.note('some output\n');
    log.addSample({ sampledAt: '2026-01-01T00:00:00Z', cpuPercent: 1, rssBytes: 2, source: 'agent' });
    jest.advanceTimersByTime(80);
    log.addSample({ sampledAt: '2026-01-01T00:00:01Z', cpuPercent: 3, rssBytes: 4, source: 'agent' });
    log.finish('process exited 0');
    expect(pushed).toEqual([
      { key: 'run-1', step: 'implement', restart: true, usage: { tokensIn: 0, tokensOut: 0, usd: 0 } },
      {
        key: 'run-1',
        step: 'implement',
        samples: [{ at: '2026-01-01T00:00:00Z', cpu: 1, memory: 2, source: 'agent' }],
        usage,
      },
      {
        key: 'run-1',
        step: 'implement',
        samples: [{ at: '2026-01-01T00:00:01Z', cpu: 3, memory: 4, source: 'agent' }],
        usage,
      },
    ]);
    for (const entry of pushed) {
      expect(entry).not.toHaveProperty('text');
      expect(entry).not.toHaveProperty('body');
    }
  });

  it('pushes nothing after it is closed', () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const { live, pushed } = liveHub();
    const log = new AttemptLog('run-1', 'implement', () => usage, live);
    log.note('output\n');
    log.close();
    jest.advanceTimersByTime(500);
    expect(pushed).toEqual([]);
  });
});
