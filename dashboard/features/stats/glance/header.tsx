'use client';

import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import type { OverviewRange } from '@contract/api';
import { usePhone } from '../../../lib/appearance/use-phone';
import { when } from '../../../lib/format/format';
import { OVERVIEW_RANGES } from './range';

const MINUTE_MS = 60_000;

/** The local date and time, read after the page has mounted and again each minute. */
function useLocalTime(): string | null {
  const [now, setNow] = useState<string | null>(null);
  useEffect(() => {
    const read = (): void => setNow(when(new Date(Date.now()).toISOString()));
    read();
    const timer = setInterval(read, MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** `At a glance`, the local date and time, and the range control. */
export function OverviewHeader({
  range,
  onRange,
}: {
  range: OverviewRange;
  onRange: (range: OverviewRange) => void;
}): ReactElement {
  const now = useLocalTime();
  const phone = usePhone();
  return (
    <Box component="header" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
      <Typography variant="body2" component="h2" sx={{ fontWeight: 600 }}>
        At a glance
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
        {now}
      </Typography>
      <ToggleButtonGroup
        size="small"
        exclusive
        value={range}
        onChange={(_, next: OverviewRange | null) => {
          if (next !== null) {
            onRange(next);
          }
        }}
        aria-label="Range"
      >
        {OVERVIEW_RANGES.map((option) => (
          <ToggleButton key={option.range} value={option.range} sx={{ px: 1.5, ...(phone ? { minHeight: 40 } : {}) }}>
            {option.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
}
