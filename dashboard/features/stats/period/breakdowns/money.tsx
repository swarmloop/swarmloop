'use client';

import type { ReactElement } from 'react';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import type { StatsPage } from '@contract/views/stats';
import { usd, wholeShare, wholeUsd } from '../../format';
import { ChartCard } from '../card';
import { stepWordOf } from '../names';
import { BarList, type BarRow } from './bar-list';

export type Spend = 'work' | 'step' | 'model' | 'effort' | 'agent';

const SPENDS: { spend: Spend; label: string }[] = [
  { spend: 'work', label: 'Work' },
  { spend: 'step', label: 'Step' },
  { spend: 'model', label: 'Model' },
  { spend: 'effort', label: 'Effort' },
  { spend: 'agent', label: 'Agent' },
];

const WORK: { key: keyof StatsPage['money']['work']; name: string }[] = [
  { key: 'reviewers', name: 'Reviewers' },
  { key: 'code', name: 'Writing code and fixes' },
  { key: 'planning', name: 'Planning and research' },
  { key: 'backlogPlanner', name: 'Backlog planner' },
];

/** The rows of the chosen tab, in the order the server gives them. Work is its four groups; steps are named in words. */
function rowsOf(money: StatsPage['money'], spend: Spend): { name: string; usd: number }[] {
  if (spend === 'work') {
    return WORK.map(({ key, name }) => ({ name, usd: money.work[key] }));
  }
  if (spend === 'step') {
    return sumByName(money.step.map((row) => ({ name: stepWordOf(row.name), usd: row.usd })));
  }
  return money[spend];
}

/** Rows that share a name become one row of their sum, largest first, so every name is one row. */
function sumByName(rows: { name: string; usd: number }[]): { name: string; usd: number }[] {
  const sums = new Map<string, number>();
  for (const row of rows) sums.set(row.name, (sums.get(row.name) ?? 0) + row.usd);
  return [...sums].map(([name, usd]) => ({ name, usd })).sort((a, b) => b.usd - a.usd);
}

/** Where the period's dollars went, by work group, step, model, effort or agent, with every row and its share. */
export function Money({
  money,
  spend,
  onSpend,
}: {
  money: StatsPage['money'];
  spend: Spend;
  onSpend: (spend: Spend) => void;
}): ReactElement {
  const list = rowsOf(money, spend);
  const total = list.reduce((sum, row) => sum + row.usd, 0);
  const largest = Math.max(0, ...list.map((row) => row.usd));
  const format = largest >= 100 ? wholeUsd : usd;
  const rows: BarRow[] =
    total === 0
      ? []
      : list.map((row) => ({
          name: row.name,
          value: row.usd,
          label: format(row.usd),
          share: wholeShare(row.usd, total),
        }));
  return (
    <ChartCard
      title="Where the money goes"
      legend={
        <ToggleButtonGroup
          size="small"
          exclusive
          value={spend}
          onChange={(_, next: Spend | null) => next && onSpend(next)}
          aria-label="Group spend by"
        >
          {SPENDS.map((entry) => (
            <ToggleButton
              key={entry.spend}
              value={entry.spend}
              sx={{ px: 1.25, py: 0.25, minHeight: { xs: 40, md: 'auto' } }}
            >
              {entry.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      }
    >
      <BarList rows={rows} color="var(--chart-money)" empty="Nothing was spent in this period." />
    </ChartCard>
  );
}
