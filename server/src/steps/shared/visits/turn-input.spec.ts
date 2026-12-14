import type { BacklogTurnRecord } from '../../../history/backlog/rows/message-writers';
import { sameAsLastTurn } from './turn-input';

function turn(turnKey: string, status: BacklogTurnRecord['status'], inputDigest: string | null): BacklogTurnRecord {
  return { backlogId: 1, turnKey, status, reason: '', nextTryAt: null, createdAt: '2026-12-03T10:00:00Z', inputDigest };
}

describe('sameAsLastTurn', () => {
  it('is true for the digest of the last applied or done turn', () => {
    expect(sameAsLastTurn([turn('a', 'done', 'x')], 'b', 'x')).toBe(true);
    expect(sameAsLastTurn([turn('a', 'applied', 'x')], 'b', 'x')).toBe(true);
  });

  it('does not compare the turn with itself, nor with a turn that did not end on its own or has no digest', () => {
    expect(sameAsLastTurn([turn('a', 'done', 'x')], 'a', 'x')).toBe(false);
    for (const status of ['running', 'waiting', 'failed'] as const) {
      expect(sameAsLastTurn([turn('a', status, 'x')], 'b', 'x')).toBe(false);
    }
    expect(sameAsLastTurn([turn('a', 'done', null)], 'b', 'x')).toBe(false);
  });

  it('compares only with the newest finished turn', () => {
    expect(sameAsLastTurn([turn('a', 'done', 'x'), turn('b', 'done', 'y')], 'c', 'x')).toBe(false);
    expect(sameAsLastTurn([turn('a', 'done', 'x'), turn('b', 'failed', 'y')], 'c', 'x')).toBe(true);
  });
});
