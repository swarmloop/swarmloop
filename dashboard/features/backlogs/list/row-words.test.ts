import type { BacklogFigures } from '@contract/backlog/figures';
import { describe, expect, it } from 'vitest';
import { backlogFiguresView } from '../../../test/fixtures/backlog-figures-fixtures';
import {
  blockedWords,
  changedWords,
  doneLine,
  mergedOfTotal,
  notStartedLine,
  shownPick,
  workingFigures,
  workingLine,
} from './row-words';

const NOW = new Date('2026-01-07T12:00:00.000Z');
const [working, notStarted, done] = backlogFiguresView().backlogs as [BacklogFigures, BacklogFigures, BacklogFigures];

function withBlock(
  figures: BacklogFigures,
  change: (block: BacklogFigures['scope']['milestones'][number]['block']) => void,
) {
  const copy = structuredClone(figures);
  const pick = shownPick(copy);
  if (pick) {
    change(pick.block);
  }
  return copy;
}

describe('row words', () => {
  it('says a working backlog by its milestone, money and the time left', () => {
    const withTime = withBlock(working, (block) => {
      block.time.leftMs = 7_200_000;
    });

    const short = withBlock(working, (block) => {
      block.time.leftMs = 27 * 60_000;
    });
    expect(workingFigures(short)?.left).toBe('about 27 min left');
    expect(workingLine(withTime)).toMatch(/^M\d+ · \S/);
    expect(workingFigures(withTime)).toEqual({ money: expect.stringMatching(/^\$/), left: 'about 2 h 0 min left' });
  });

  it('says the running count when no time left is known, and the blocked count while a task is blocked', () => {
    const noTime = withBlock(working, (block) => {
      block.time.leftMs = null;
      block.tasks.running = 3;
    });

    expect(workingFigures(noTime)?.left).toBe('3 running');
    expect(blockedWords(noTime)).toBe('1 blocked');
    expect(blockedWords({ ...noTime, active: null })).toBeNull();
  });

  it('says a backlog not started by its next milestone or by having no tasks yet', () => {
    expect(notStartedLine(notStarted)).toMatch(/^M2 not started · \S/);
    const empty = withBlock(notStarted, (block) => {
      block.tasks.total = 0;
    });
    expect(notStartedLine(empty)).toBe('M2 · no tasks yet');
  });

  it('says the day of the last change', () => {
    const afterDone = structuredClone(notStarted);
    Object.assign(afterDone.scope.milestones[0] as object, { number: 1, status: 'accepted' });
    expect(changedWords({ ...afterDone, changedAt: '2026-01-07T09:00:00.000Z' }, NOW)).toBe(
      'M1 done · last change Today',
    );
    const first = { ...afterDone, shown: 1, changedAt: '2026-01-06T09:00:00.000Z' };
    expect(changedWords(first, NOW)).toBe('last change Yesterday');
  });

  it('says a done backlog by its end day and money', () => {
    const finished = withBlock(done, (block) => {
      block.time.endAt = '2026-01-07T08:00:00.000Z';
      block.money.total.usd = 12.5;
    });

    expect(doneLine(finished, NOW)).toEqual({ words: 'M1 done · Today', money: '$13' });
  });

  it('gives merged over total of the shown milestone, and none for a backlog not started', () => {
    const pick = shownPick(working);
    expect(mergedOfTotal(working)).toBe(`${pick?.block.tasks.merged}/${pick?.block.tasks.total}`);
    expect(mergedOfTotal(done)).toMatch(/^\d+\/\d+$/);
    expect(mergedOfTotal(notStarted)).toBeNull();
  });

  it('finds the shown milestone among the proposed ones when the scope lacks it', () => {
    const proposed = { ...working, shown: 3 };
    expect(shownPick(proposed)?.title).toBe('Archive');
    expect(shownPick({ ...working, shown: null })).toBeNull();
  });
});
