import { describe, expect, it } from 'vitest';
import { parseStarAnswer, showsStar } from './star-answer';

const DAY_MS = 24 * 60 * 60 * 1000;
const CLOSED_AT = Date.parse('2026-01-07T08:00:00.000Z');
const OLDER_MERGE = '2026-01-06T08:00:00.000Z';
const NEWER_MERGE = '2026-01-07T12:00:00.000Z';

function closedAt(closes: number): { closes: number; at: number } {
  return { closes, at: CLOSED_AT };
}

describe('showsStar', () => {
  it('shows nothing without a merge of the shown backlog', () => {
    expect(showsStar(null, null, CLOSED_AT)).toBe(false);
  });

  it('shows after a merge when the card was never answered', () => {
    expect(showsStar(null, OLDER_MERGE, CLOSED_AT)).toBe(true);
  });

  it('stays away within the day after a close, even with a newer merge', () => {
    expect(showsStar(closedAt(1), NEWER_MERGE, CLOSED_AT + DAY_MS - 1)).toBe(false);
  });

  it('stays away after the day when the last merge is not later than the close', () => {
    expect(showsStar(closedAt(1), OLDER_MERGE, CLOSED_AT + DAY_MS)).toBe(false);
  });

  it('shows after the day when the last merge is later than the close', () => {
    expect(showsStar(closedAt(1), NEWER_MERGE, CLOSED_AT + DAY_MS)).toBe(true);
  });

  it('shows after the sixth close and never after the seventh', () => {
    expect(showsStar(closedAt(6), NEWER_MERGE, CLOSED_AT + DAY_MS)).toBe(true);
    expect(showsStar(closedAt(7), NEWER_MERGE, CLOSED_AT + DAY_MS)).toBe(false);
  });

  it('never shows once the link was followed', () => {
    expect(showsStar('followed', NEWER_MERGE, CLOSED_AT + 10 * DAY_MS)).toBe(false);
  });
});

describe('parseStarAnswer', () => {
  it('reads a missing value as never answered', () => {
    expect(parseStarAnswer(null)).toBeNull();
  });

  it('reads the followed word and a close record', () => {
    expect(parseStarAnswer('followed')).toBe('followed');
    expect(parseStarAnswer(JSON.stringify({ closes: 2, at: CLOSED_AT }))).toEqual({ closes: 2, at: CLOSED_AT });
  });

  it('reads an unreadable value as never answered', () => {
    expect(parseStarAnswer('not json')).toBeNull();
    expect(parseStarAnswer(JSON.stringify({ closes: 'two' }))).toBeNull();
  });
});
