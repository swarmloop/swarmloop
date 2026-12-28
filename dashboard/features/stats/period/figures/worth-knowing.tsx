'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { StatsPage } from '@contract/views/stats';
import { FigureCard } from '../../../../components/ui/cards/figure-card';
import { MONO } from '../../charts/chart-parts';
import { dayMonth, hourLabel, spanInWords, usd, wholeShare, wholeUsd } from '../../format';
import { count, money, plural } from '../../../../lib/format/format';

/** One item of the card: a large figure over a sentence. */
interface WorthItem {
  big: string;
  text: string;
}

/** The share of finished tasks merged at the first try, in counts. */
function firstTryItem(tasks: StatsPage['tasks']): WorthItem | null {
  if (tasks.finished === 0) {
    return null;
  }
  const first = tasks.finished - tasks.back;
  return {
    big: wholeShare(first, tasks.finished),
    text: `${count(first)} of ${count(tasks.finished)} ${plural(tasks.finished, 'task', 'tasks')} merged at the first try.`,
  };
}

/** How many tasks an epic costs, from the averages of the finished epics and tasks. */
function epicCostItem(epics: StatsPage['epics'], tasks: StatsPage['tasks']): WorthItem | null {
  if (epics.finished === 0 || epics.averageUsd === null || tasks.averageUsd === null || tasks.averageUsd <= 0) {
    return null;
  }
  const n = Math.round(epics.averageUsd / tasks.averageUsd);
  return {
    big: `${n}×`,
    text: `An epic costs about ${n} ${plural(n, 'task', 'tasks')}: ${wholeUsd(epics.averageUsd)} against ${money(tasks.averageUsd)} on average.`,
  };
}

/** The day or hour that spent the most. An hour ends where the next one starts, so 23 ends at 00:00. */
function busiestItem(unit: StatsPage['unit'], busiest: StatsPage['busiest']): WorthItem | null {
  if (busiest === null) {
    return null;
  }
  if (unit === 'day') {
    return { big: wholeUsd(busiest.usd), text: `Spent on ${dayMonth(busiest.key)}, the busiest day.` };
  }
  const next = String((Number(busiest.key) + 1) % 24).padStart(2, '0');
  return {
    big: wholeUsd(busiest.usd),
    text: `Spent between ${hourLabel(busiest.key)} and ${hourLabel(next)}, the busiest hour.`,
  };
}

/** The dearest finished epic of the period, or its dearest run when no epic finished. The epic's cost is not shown for a run. */
function dearestItem(dearest: StatsPage['dearest']): WorthItem | null {
  if (dearest === null) {
    return null;
  }
  const time = spanInWords(dearest.ms);
  const returns =
    dearest.returns === 0 ? 'no returns' : `${count(dearest.returns)} ${plural(dearest.returns, 'return', 'returns')}`;
  if (dearest.kind === 'epic') {
    return {
      big: usd(dearest.usd),
      text: `The dearest epic: “${dearest.title}”. ${count(dearest.tasks)} ${plural(dearest.tasks, 'task', 'tasks')}, ${time}, ${returns}.`,
    };
  }
  return { big: usd(dearest.usd), text: `The dearest run: “${dearest.title}”. ${time}, ${returns}.` };
}

/** Four facts about the period: the first-try share, what an epic costs in tasks, the busiest day or hour, and the dearest unit. */
export function WorthKnowing({
  unit,
  tasks,
  epics,
  busiest,
  dearest,
}: {
  unit: StatsPage['unit'];
  tasks: StatsPage['tasks'];
  epics: StatsPage['epics'];
  busiest: StatsPage['busiest'];
  dearest: StatsPage['dearest'];
}): ReactElement {
  const items = [
    firstTryItem(tasks),
    epicCostItem(epics, tasks),
    busiestItem(unit, busiest),
    dearestItem(dearest),
  ].filter((item): item is WorthItem => item !== null);
  return (
    <FigureCard component="section" aria-label="Worth knowing" sx={{ p: { xs: 2, md: 2.5 } }}>
      <Typography variant="subtitle2" color="text.secondary" sx={{ fontWeight: 500, mb: 1.5 }}>
        Worth knowing
      </Typography>
      {items.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          Nothing to say about this period yet. Pick a longer one.
        </Typography>
      ) : (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: `repeat(${items.length}, 1fr)` }, gap: 2.5 }}>
          {items.map((item) => (
            <Box key={item.text}>
              <Typography sx={{ fontFamily: MONO, fontSize: 26, fontWeight: 600, lineHeight: 1.2 }}>
                {item.big}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {item.text}
              </Typography>
            </Box>
          ))}
        </Box>
      )}
    </FigureCard>
  );
}
