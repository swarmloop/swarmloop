import type { ReactElement } from 'react';
import type { ChecksView } from '@contract/views/stats';
import { FigureCard } from '../../../components/ui/cards/figure-card';
import { minutesTenths } from '../../../lib/format/format';
import { BarFigure, CardHead, MONO, ScrollTable, Td, Th } from './card-table';

type Line = ChecksView['checks'][number];

const PERIODS = [
  { key: 'day', note: 'last 24 h' },
  { key: 'week', note: 'last 7 days' },
] as const;

/** The width in pixels of the longest bar. */
const BAR_WIDTH = 72;

function minutes(ms: number | null): string {
  return ms === null ? '–' : minutesTenths(ms);
}

function percent(value: number | null): string {
  return value === null ? '–' : `${Math.round(value)}%`;
}

/** A figure in mono: the 24-hour one in full, the 7-day one quieter, and in warning colour when flagged. */
function figureSx(period: 'day' | 'week', warn: boolean) {
  return {
    fontFamily: MONO,
    fontWeight: period === 'day' ? 500 : 400,
    color: warn ? 'warning.main' : period === 'day' ? 'text.primary' : 'text.secondary',
  };
}

/** Each local check: how long it ran, waited before it started and failed, over 24 hours and 7 days. */
export function ChecksCard({ view }: { view: ChecksView }): ReactElement {
  const longest = Math.max(1, ...view.checks.flatMap((check) => [check.day.runningMs ?? 0, check.week.runningMs ?? 0]));
  return (
    <FigureCard component="section" aria-label="Checks">
      <CardHead title="Checks">
        Each local check: how long one takes, how long it waits before it starts, and how often it fails. Orange is at
        least one and a half times worse than over the last 7 days.
      </CardHead>
      <ScrollTable label="Checks">
        <thead>
          <tr>
            <Th name="Check" />
            {PERIODS.map((period) => (
              <Th key={`ran-${period.key}`} name="Ran" note={period.note} />
            ))}
            {PERIODS.map((period) => (
              <Th key={`wait-${period.key}`} name="Waited to start" note={period.note} />
            ))}
            {PERIODS.map((period) => (
              <Th key={`failed-${period.key}`} name="Failed" note={period.note} />
            ))}
          </tr>
        </thead>
        <tbody>
          {view.checks.map((check: Line) => (
            <tr key={check.name}>
              <Td sx={{ fontWeight: 600 }}>{check.name}</Td>
              {PERIODS.map((period) => (
                <Td key={period.key}>
                  <BarFigure
                    ms={check[period.key].runningMs}
                    longest={longest}
                    maxWidth={BAR_WIDTH}
                    words={minutes(check[period.key].runningMs)}
                    strong={period.key === 'day'}
                    color={period.key === 'day' && check.warn.running ? 'warning.main' : undefined}
                  />
                </Td>
              ))}
              {PERIODS.map((period) => (
                <Td key={period.key} sx={figureSx(period.key, period.key === 'day' && check.warn.waiting)}>
                  {minutes(check[period.key].waitingMs)}
                </Td>
              ))}
              {PERIODS.map((period) => (
                <Td key={period.key} sx={figureSx(period.key, period.key === 'day' && check.warn.failures)}>
                  {percent(check[period.key].failedPct)}
                </Td>
              ))}
            </tr>
          ))}
        </tbody>
      </ScrollTable>
    </FigureCard>
  );
}
