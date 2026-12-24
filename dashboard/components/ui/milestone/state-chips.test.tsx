import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { StateChips } from './state-chips';

const [inshop] = overviewScopes();
const MINUTE = 60_000;
const chipsOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('.MuiChip-root')).map((chip) => chip.textContent);

describe('StateChips', () => {
  beforeEach(() => {
    // The fixture's last merge was 2 h 33 min before this instant.
    vi.useFakeTimers({
      now: Date.parse('2026-01-07T12:00:00.000Z'),
      toFake: ['Date', 'setInterval', 'clearInterval'],
    });
  });
  afterEach(() => vi.useRealTimers());

  it('counts the time since the last merge on from the sent time with the page clock', () => {
    const { container } = render(<StateChips scope={inshop} />);
    expect(chipsOf(container)[1]).toBe('last merge 2 h 33 min ago');

    act(() => {
      vi.advanceTimersByTime(10 * MINUTE);
    });

    expect(chipsOf(container)[1]).toBe('last merge 2 h 43 min ago');
  });

  it('says there is no merge yet while the scope has none', () => {
    const { container } = render(<StateChips scope={{ ...inshop, lastMergeAt: null, sinceMergeMs: null }} />);
    expect(chipsOf(container)[1]).toBe('no merge yet');
  });
});
