import { describe, expect, it } from 'vitest';
import { TAKES_LONGER, WAITS_FOR_YOU } from '@contract/views/eta';
import { etaText } from './eta-words';

const NOW = Date.parse('2026-11-12T12:00:00.000Z');
const MIN = 60_000;

describe('etaText', () => {
  it('counts a stored time down to now', () => {
    const eta = { leftMs: 25 * MIN, doneAt: new Date(NOW + 25 * MIN).toISOString() };

    expect(etaText(eta, NOW)).toMatchObject({ text: '~25m left', leftMs: 25 * MIN });
    expect(etaText(eta, NOW + 15 * MIN)).toMatchObject({ text: '~10m left', leftMs: 10 * MIN });
  });

  it('says takes longer than usual with no time once the estimate is past its end', () => {
    const eta = { leftMs: 25 * MIN, doneAt: new Date(NOW + 25 * MIN).toISOString() };

    expect(etaText(eta, NOW + 30 * MIN)).toMatchObject({ text: 'takes longer than usual', leftMs: null });
  });

  it('shows the words of a run that has run longer than every earlier run in place of a time', () => {
    expect(etaText(TAKES_LONGER, NOW).text).toBe('takes longer than usual');
  });

  it('shows waits for you for a run that waits for a person', () => {
    expect(etaText(WAITS_FOR_YOU, NOW).text).toBe('waits for you');
  });
});
