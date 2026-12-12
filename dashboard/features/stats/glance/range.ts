'use client';

import { useEffect, useState } from 'react';
import type { OverviewRange } from '@contract/api';
import { useViewUrl } from '../../../lib/view-url';

export const OVERVIEW_RANGES: { range: OverviewRange; label: string }[] = [
  { range: 'day', label: 'Day' },
  { range: 'week', label: 'Week' },
  { range: '30d', label: '30 days' },
  { range: 'all', label: 'All' },
];

const STORAGE_KEY = 'swarmloop.overview.range';
const DEFAULT_RANGE: OverviewRange = 'week';

/** What an older build stored: the number of days of its range. */
const OLD_DAYS = new Map<string, OverviewRange>([
  ['7', 'week'],
  ['30', '30d'],
  ['0', 'all'],
]);

function storedRange(): OverviewRange | null {
  const stored = window.localStorage.getItem(STORAGE_KEY);
  if (stored === null) {
    return null;
  }
  return OVERVIEW_RANGES.find((option) => option.range === stored)?.range ?? OLD_DAYS.get(stored) ?? null;
}

/** The range of the Overview: the `period` word of the URL, else the choice kept in this browser, else Week. */
export function useOverviewRange(): [OverviewRange, (range: OverviewRange) => void] {
  const { words, go } = useViewUrl();
  const [kept, setRange] = useState<OverviewRange>(DEFAULT_RANGE);
  const word = words.get('period');
  const range = OVERVIEW_RANGES.find((option) => option.range === word)?.range ?? kept;
  useEffect(() => {
    const stored = storedRange();
    if (stored !== null) {
      setRange(stored);
    }
  }, []);
  return [
    range,
    (next) => {
      setRange(next);
      go({ words: { period: next } });
      window.localStorage.setItem(STORAGE_KEY, next);
    },
  ];
}
