import type { DocumentEntity, StepStatEntity } from '../../history/entities';
import type { LatestRow } from '../../history/step-status';
import { checkedSections } from '../../testing/result-answer';
import { storedReading } from './stored-status';

/**
 * A planner's turn on a review question: the run is held at code-review, and its code-review row waits for the
 * answer. While the planner answers, the reviewers keep the words they have (R72), so no reader gives them preparing.
 */

/** The newest rows of the round: three finished reviewers and the open report. */
const LATEST = new Map<string, LatestRow>([
  ['code-review-requirements', { status: 'done', open: false }],
  ['code-review-code', { status: 'returned', open: false }],
  ['code-review-behavior', { status: 'done', open: false }],
  ['code-review', { status: 'waiting', open: true }],
]);

/** The finished visits of the round, one per reviewer, each holding its stored review result. */
const STATS = [
  { id: 1, step: 'code-review', status: 'done', killReason: null },
  { id: 2, step: 'code-review', status: 'returned', killReason: null },
] as StepStatEntity[];

const result = (stepStatId: number, angle: string, decision: 'ok' | 'return'): DocumentEntity =>
  ({
    stepStatId,
    kind: `review_${angle}_result`,
    body: JSON.stringify({ decision, review: 'r', summary: [], ...checkedSections(angle) }),
  }) as DocumentEntity;

const DOCUMENTS = [
  result(1, 'requirements', 'ok'),
  result(2, 'code', 'return'),
  result(1, 'behavior', 'ok'),
] as DocumentEntity[];

describe('stored reading during a planner turn on a review question', () => {
  const reading = storedReading(LATEST, STATS, DOCUMENTS);

  it('shows each reviewer and the report with its stored word', () => {
    expect(reading.board.get('code-review-requirements')).toBe('done');
    expect(reading.board.get('code-review-code')).toBe('returned');
    expect(reading.board.get('code-review-behavior')).toBe('done');
    expect(reading.board.get('code-review')).toBe('waiting');
  });

  it('shows no reviewer or the report as preparing', () => {
    const words = [...reading.board.entries()].filter(([name]) => name.startsWith('code-review'));
    expect(words.map(([, word]) => word)).not.toContain('preparing');
  });
});
