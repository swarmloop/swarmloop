import type { LiveChange } from '../../../live/change';
import { LiveHub } from '../../../live/live.hub';
import { OpenReviewRounds } from './open-review-rounds';

describe('open review rounds', () => {
  it('notifies the live view when the open round is set, refined and cleared, naming the round each time', () => {
    const live = new LiveHub();
    const changed: LiveChange[] = [];
    live.onChanged((change) => changed.push(change));
    const rounds = new OpenReviewRounds(live);
    const roundsOf = (): Array<string | undefined> =>
      changed.map((change) => (change.kind === 'review-round' ? change.round : undefined));

    rounds.open('PROJ-1', { reviewers: ['quality'], reportDue: false, reportStarted: false });
    expect(changed).toEqual([{ kind: 'review-round', key: 'PROJ-1', step: 'code-review', round: expect.any(String) }]);
    expect(rounds.of('PROJ-1')?.reviewers).toEqual(['quality']);

    rounds.open('PROJ-1', { reviewers: ['quality', 'security'], reportDue: true, reportStarted: false });
    expect(changed).toHaveLength(2);
    expect(rounds.of('PROJ-1')?.reviewers).toEqual(['quality', 'security']);

    rounds.reportStarted('PROJ-1');
    expect(changed).toHaveLength(3);
    expect(rounds.of('PROJ-1')?.reportStarted).toBe(true);

    rounds.close('PROJ-1');
    expect(changed).toHaveLength(4);
    expect(rounds.of('PROJ-1')).toBeUndefined();
    expect(new Set(roundsOf()).size).toBe(1);

    rounds.close('PROJ-1');
    rounds.reportStarted('PROJ-1');
    expect(changed).toHaveLength(4);
  });

  it('names a round opened after another closed with another id', () => {
    const live = new LiveHub();
    const rounds: Array<string | undefined> = [];
    live.onChanged((change) => rounds.push(change.kind === 'review-round' ? change.round : undefined));
    const open = new OpenReviewRounds(live);
    open.open('PROJ-1', { reviewers: ['quality'], reportDue: false, reportStarted: false });
    open.close('PROJ-1');
    open.open('PROJ-1', { reviewers: ['quality'], reportDue: false, reportStarted: false });
    expect(rounds[0]).toBe(rounds[1]);
    expect(rounds[2]).not.toBe(rounds[0]);
  });
});
