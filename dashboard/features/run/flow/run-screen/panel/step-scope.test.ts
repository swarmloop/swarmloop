import { describe, expect, it } from 'vitest';
import { flowView } from '../../../../../test/fixtures/fixtures';
import { runFactsOf } from './step-scope';

const edge = (at: string, workedOn?: boolean) => ({
  counter: 'review',
  count: 1,
  from: 'code-review',
  to: 'implement',
  at,
  words: `Code review sent it back ${at}`,
  ...(workedOn ? { workedOn } : {}),
});

function facts(returns: ReturnType<typeof edge>[], step = 'implement') {
  const flow = flowView({ currentStep: 'implement', returns });
  return runFactsOf(flow, step);
}

describe('runFactsOf', () => {
  it('takes the newest return that no later attempt worked on', () => {
    const { sentBack } = facts([edge('2026-01-01T09:00:00.000Z'), edge('2026-01-01T10:00:00.000Z')]);

    expect(sentBack?.at).toBe('2026-01-01T10:00:00.000Z');
  });

  it('lets a worked-on newest return give way to an older one that is not', () => {
    const { sentBack } = facts([edge('2026-01-01T09:00:00.000Z'), edge('2026-01-01T10:00:00.000Z', true)]);

    expect(sentBack?.at).toBe('2026-01-01T09:00:00.000Z');
  });

  it('has no return on top when every return was worked on, so the wait card shows', () => {
    const { sentBack, cameBack } = facts([edge('2026-01-01T10:00:00.000Z', true)]);

    expect(sentBack).toBeUndefined();
    expect(cameBack).toBe(false);
  });
});
