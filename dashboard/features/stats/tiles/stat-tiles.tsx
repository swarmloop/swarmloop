'use client';

import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import type { StatsTotals, StatsUnit } from '@contract/api';
import { CHART, OUTCOMES } from '../charts/chart-parts';
import { big, hours, percent, returnsByKind, usd } from '../format';

/** The columns of the tile grid from md up; the tiles' spans add up to whole rows of them. */
export const TILE_COLUMNS = 4;

function Tile({
  label,
  value,
  span = 1,
  children,
}: {
  label: string;
  value: string;
  /** How many columns the tile takes from md up. */
  span?: number;
  children?: ReactNode;
}): ReactElement {
  return (
    <Paper
      variant="outlined"
      sx={{ p: 2, minWidth: 0, gridColumn: { md: `span ${span}` } }}
      aria-label={`${label}: ${value}`}
      data-span={span}
    >
      <Typography variant="body2" color="text.secondary" noWrap>
        {label}
      </Typography>
      <Typography sx={{ fontSize: 30, fontWeight: 600, letterSpacing: '-0.03em', lineHeight: 1.2, mt: 0.25 }}>
        {value}
      </Typography>
      <Box sx={{ mt: 0.5, fontSize: 13, color: 'text.secondary', minHeight: 20 }}>{children}</Box>
    </Paper>
  );
}

/** A thin bar split by outcome, so the share of each reads at a glance. Labels sit under it. */
function OutcomeBar({ totals }: { totals: StatsTotals }): ReactElement {
  const parts = OUTCOMES.filter(({ outcome }) => totals[outcome] > 0);
  return (
    <Box>
      <Box
        sx={{ display: 'flex', gap: '2px', height: 6, borderRadius: 3, overflow: 'hidden', bgcolor: 'action.hover' }}
      >
        {parts.map(({ outcome }) => (
          <Box key={outcome} sx={{ flex: totals[outcome], bgcolor: CHART[outcome] }} />
        ))}
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1.25, mt: 0.75 }}>
        {OUTCOMES.map(({ outcome, label }) => (
          <span key={outcome}>
            <Box component="span" sx={{ fontWeight: 600, color: 'text.primary' }}>
              {totals[outcome]}
            </Box>{' '}
            {label.toLowerCase()}
          </span>
        ))}
      </Box>
    </Box>
  );
}

/** What most tasks did: the median of returns per task, in words. */
function mostTasks(median: number | null): string {
  if (median === 0) {
    return 'most pass first time';
  }
  return median === 1 ? 'most come back once' : `most come back ${median} times`;
}

export function StatTiles({
  totals,
  tasks,
  days,
}: {
  totals: StatsTotals;
  tasks: StatsUnit;
  days: number;
}): ReactElement {
  const finished = totals.done + totals.failed;
  const returns = totals.returnsByKind.reduce((sum, { returns: count }) => sum + count, 0);
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: {
          xs: 'repeat(2, minmax(0, 1fr))',
          md: `repeat(${TILE_COLUMNS}, minmax(0, 1fr))`,
        },
        gap: 2,
      }}
    >
      <Tile label="Runs" value={String(totals.runs)}>
        <OutcomeBar totals={totals} />
      </Tile>
      <Tile label="Success rate" value={percent(totals.done, finished)}>
        {finished > 0 ? `${totals.done} of ${finished} finished runs` : 'no run has finished'}
      </Tile>
      <Tile label="Merged" value={percent(totals.merged, finished)}>
        {finished > 0
          ? `${totals.merged} of ${finished} finished runs reached the default branch`
          : 'no run has finished'}
      </Tile>
      <Tile label="Closed" value={String(totals.closed)}>
        {totals.closed > 0 ? 'merge requests closed without a merge' : 'none closed without a merge'}
      </Tile>
      <Tile label="First-pass rate" value={percent(totals.firstPass, totals.done)}>
        {totals.done > 0 ? `${totals.firstPass} done runs never went back` : 'no run is done'}
      </Tile>
      <Tile label="Spend" value={usd(totals.usd)}>
        {totals.done > 0 ? `${usd(totals.usd / totals.done)} per done run` : 'no run is done'}
      </Tile>
      <Tile
        label="Returns"
        span={2}
        value={tasks.finished > 0 ? `${percent(tasks.back, tasks.finished)} came back` : '—'}
      >
        {tasks.finished > 0
          ? `${mostTasks(tasks.medianReturns)} · ${returns} ${returns === 1 ? 'return' : 'returns'} in ${days} ${days === 1 ? 'day' : 'days'}: ${returnsByKind(totals.returnsByKind, ', ')}`
          : 'no task is done'}
      </Tile>
      <Tile label="Agent time" span={2} value={hours(totals.agentMs)}>
        {totals.medianDoneMs !== null
          ? `median run ${hours(totals.medianDoneMs)}`
          : `${big(totals.tokensIn + totals.tokensOut)} tokens`}
      </Tile>
      <Tile label="Usage limits" span={2} value={String(totals.limits)}>
        {totals.limits > 0 ? 'launches that hit a provider limit' : 'no launch hit a provider limit'}
      </Tile>
    </Box>
  );
}
