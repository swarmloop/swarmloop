import type { OverviewMoney } from '../../../contract/api';
import type { QuarterRow } from '../../../history/kept-figures/figure-reads';
import { PLANNER_STEP } from '../../../history/kept-figures/figure-writes';
import { spendGroupOf } from '../../stats/counting';

/**
 * The range's spend in its four groups, from the quarter rows of its window: the backlog planner's turns are the rows of
 * its own step, every other row goes to the group of its step. The rows are those of the window, so the groups add up to
 * the period's spend.
 */
export function moneyOf(quarters: Pick<QuarterRow, 'step' | 'usd'>[]): OverviewMoney {
  const money: OverviewMoney = { reviewers: 0, code: 0, planning: 0, backlogPlanner: 0 };
  for (const { step, usd } of quarters) {
    if (usd === 0) continue;
    money[step === PLANNER_STEP ? 'backlogPlanner' : spendGroupOf(step)] += usd;
  }
  return money;
}
