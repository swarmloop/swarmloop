import type { OverviewMoney } from '../../../contract/api';
import type { StatsStepRow } from '../../../history/stats/stats.repository';
import type { StatsTurnRow } from '../../../history/stats/turns';
import { bucketsOf, spendGroupOf, totalOf } from '../../stats/counting';
import type { CountWindow } from './period';

type MoneyStep = Pick<StatsStepRow, 'step' | 'usd' | 'finishedAt'>;

type MoneyTurn = Pick<StatsTurnRow, 'usd' | 'finishedAt'>;

/** The spend of the given steps and turns inside the window, by the one counting rule. */
export function spendOf(steps: MoneyStep[], turns: MoneyTurn[], window: CountWindow): number {
  return totalOf(bucketsOf({ steps, turns, doneRuns: [], loops: [] }, window)).usd;
}

/**
 * The range's spend in its four groups. Each group is counted by the one rule over the same window as the period, so a
 * record outside the window (`StatsRows.steps` also holds every step of the runs listed) is left out and the groups add
 * up to the period's spend.
 */
export function moneyOf(rows: { steps: MoneyStep[]; turns: MoneyTurn[] }, window: CountWindow): OverviewMoney {
  const group = (name: 'reviewers' | 'planning' | 'code'): number =>
    spendOf(
      rows.steps.filter(({ step }) => spendGroupOf(step) === name),
      [],
      window,
    );
  return {
    reviewers: group('reviewers'),
    code: group('code'),
    planning: group('planning'),
    backlogPlanner: spendOf([], rows.turns, window),
  };
}
