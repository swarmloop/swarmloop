'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import type { StatsPage, StatsRangeWord } from '@contract/views/stats';
import { dayMonth } from '../../format';

const RANGES: { word: StatsRangeWord; label: string }[] = [
  { word: '1d', label: '1 day' },
  { word: '7d', label: '7 days' },
  { word: '30d', label: '30 days' },
  { word: 'all', label: 'All time' },
];

/** The period's first and last days, and what orange means for the chosen range. */
function sentence(range: StatsRangeWord, from: string, to: string, compared: boolean): string {
  if (range === '1d') {
    return compared
      ? `Today, ${dayMonth(to)}, by hour, next to the whole of yesterday. Orange: worse than yesterday.`
      : `Today, ${dayMonth(to)}, by hour.`;
  }
  const dates = `${dayMonth(from)} – ${dayMonth(to)}.`;
  if (range === 'all' || !compared) {
    return dates;
  }
  const days = range === '7d' ? 7 : 30;
  return `${dates} Orange: worse than the previous ${days} days.`;
}

/** The range of the Stats page: a group of four words, and the dates of the period beside it. */
export function RangeBar({
  range,
  from,
  to,
  compared,
  onRange,
}: {
  range: StatsRangeWord;
  from: StatsPage['from'];
  to: StatsPage['to'];
  compared: StatsPage['compared'];
  onRange: (range: StatsRangeWord) => void;
}): ReactElement {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1.5 }}>
      <ToggleButtonGroup
        size="small"
        exclusive
        value={range}
        onChange={(_, next: StatsRangeWord | null) => {
          if (next !== null) {
            onRange(next);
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
      <Typography variant="body2" color="text.secondary">
        {sentence(range, from, to, compared)}
      </Typography>
    </Box>
  );
}
