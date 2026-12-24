'use client';

import { useEffect, type ReactElement } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { useViewUrl } from '../../lib/view-url';
import { useLiveActions, useLiveBridge } from '../shell';
import { MergeShare, TimeToMerge } from './charts/merge-charts';
import { MoneyBreakdown, Returns } from './tiles/money-and-returns';
import { UnitsPerDay } from './charts/runs-per-day';
import { SpendPerDay } from './charts/spend-per-day';
import { StallsPerDay } from './charts/stalls-per-day';
import { StatTiles, TILE_COLUMNS } from './tiles/stat-tiles';
import { dayLabel } from './format';
import { TopRuns } from './tiles/top-runs';
import { UnitFigures } from './tiles/unit-figures';

const RANGES = [
  { word: '7d', days: 7, label: '7 days' },
  { word: '30d', days: 30, label: '30 days' },
  { word: '90d', days: 90, label: '90 days' },
  { word: 'all', days: 0, label: 'All time' },
];
const DEFAULT_RANGE = RANGES[1];

/**
 * Statistics of the runs started in the chosen range. The section asks the live socket for the range and shows what it
 * answers: the whole report first, then the parts that change, so nothing is read again on a change.
 */
export function StatsSection(): ReactElement {
  const { watchStats, unwatchStats } = useLiveActions();
  const stats = useLiveBridge((snapshot) => snapshot.stats);
  const failed = useLiveBridge((snapshot) => snapshot.statsFailed);
  const { words, go } = useViewUrl();
  const range = RANGES.find((entry) => entry.word === words.get('range')) ?? DEFAULT_RANGE;
  const days = range.days;
  const day = words.get('day');
  const unit = words.get('unit');
  const validDay = day !== null && /^\d{4}-\d{2}-\d{2}$/.test(day);
  const pick: { day: string; unit: 'epics' | 'tasks' } | null =
    validDay && (unit === 'epics' || unit === 'tasks') ? { day, unit } : null;
  const pickOn = (on: 'epics' | 'tasks') => (next: string | null) =>
    go({ words: next === null ? { day: null, unit: null } : { day: next, unit: on } });
  const clearPick = (): void => go({ words: { day: null, unit: null } });

  // The watch ends with the section: the server answers no Stats to a client that shows none.
  useEffect(() => {
    watchStats(days, localOffset());
    return unwatchStats;
  }, [watchStats, unwatchStats, days]);

  return (
    <Box
      component="section"
      id="statistics"
      aria-label="Statistics"
      sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 2 }}>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={range.word}
          onChange={(_, next: string | null) => {
            if (next !== null) {
              go({ words: { range: next, day: null, unit: null } });
            }
          }}
          aria-label="Range"
        >
          {RANGES.map((entry) => (
            <ToggleButton key={entry.word} value={entry.word} sx={{ px: 1.5 }}>
              {entry.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        {stats ? (
          <Typography variant="body2" color="text.secondary">
            runs started {dayLabel(stats.from)} – {dayLabel(stats.to)}
          </Typography>
        ) : null}
      </Box>
      {failed ? (
        <Alert
          severity="warning"
          action={
            <Button color="inherit" size="small" onClick={() => watchStats(days, localOffset())}>
              Retry
            </Button>
          }
        >
          Statistics are not available: {failed}
        </Alert>
      ) : null}
      {stats || failed ? null : <Loading />}
      {stats ? (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <UnitFigures epics={stats.epics} tasks={stats.tasks} />
          <StatTiles totals={stats.totals} tasks={stats.tasks} days={stats.days.length} />
          <UnitsPerDay
            unit="tasks"
            days={stats.days}
            total={stats.tasks}
            selected={pick?.unit === 'tasks' ? pick.day : null}
            onSelect={pickOn('tasks')}
          />
          <UnitsPerDay
            unit="epics"
            days={stats.days}
            total={stats.epics}
            selected={pick?.unit === 'epics' ? pick.day : null}
            onSelect={pickOn('epics')}
          />
          <SpendPerDay days={stats.days} totals={stats.totals} tasks={stats.tasks} />
          <StallsPerDay days={stats.days} stalls={stats.totals.stalls} />
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2 }}>
            <MergeShare days={stats.days} totals={stats.totals} />
            <TimeToMerge days={stats.days} totals={stats.totals} />
          </Box>
          <MoneyBreakdown stats={stats} />
          <Returns stats={stats} />
          <TopRuns runs={stats.runs} subtasks={stats.subtasks} pick={pick} onClearDay={clearPick} />
        </Box>
      ) : null}
    </Box>
  );
}

/** Minutes this browser is behind UTC now, as the server wants them for local days. */
function localOffset(): number {
  return new Date(Date.now()).getTimezoneOffset();
}

function Loading(): ReactElement {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }} aria-busy="true">
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: 'repeat(2, 1fr)', md: `repeat(${TILE_COLUMNS}, 1fr)` },
          gap: 2,
        }}
      >
        {[0, 1, 2, 3, 4, 5, 6, 7].map((index) => (
          <Skeleton key={index} variant="rounded" height={112} />
        ))}
      </Box>
      <Skeleton variant="rounded" height={300} />
    </Box>
  );
}
