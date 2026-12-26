import type { ReactElement } from 'react';
import Typography from '@mui/material/Typography';
import type { ChecksView } from '@contract/views/stats';
import { FigureCard } from '../../../components/ui/cards/figure-card';
import { minutesTenths, plural } from '../../../lib/format/format';
import { BarFigure, CardHead, ScrollTable, Td, Th } from './card-table';

/** The width in pixels of the longest bar. */
const BAR_WIDTH = 168;

const PERIODS = [
  { key: 'day', field: 'dayMs' },
  { key: 'week', field: 'weekMs' },
] as const;

function minutes(ms: number | null): string {
  return ms === null ? '–' : minutesTenths(ms);
}

/** Each CI job's median time over 24 hours and 7 days; the first listed one ends last and so sets the time of CI. */
export function CiJobsCard({ view }: { view: ChecksView }): ReactElement {
  const { listed, underMinute } = view.ciJobs;
  const longest = Math.max(1, ...listed.flatMap((job) => [job.dayMs ?? 0, job.weekMs ?? 0]));
  return (
    <FigureCard component="section" aria-label="CI jobs">
      <CardHead title="CI jobs">
        How long each job takes. They run side by side, so only the longest one sets how long CI takes.
        {underMinute > 0
          ? ` ${underMinute} more ${plural(underMinute, 'job takes', 'jobs take')} under a minute each.`
          : ''}
      </CardHead>
      <ScrollTable label="CI jobs">
        <thead>
          <tr>
            <Th name="CI job" />
            <Th name="Ran" note="last 24 h" />
            <Th name="Ran" note="last 7 days" />
          </tr>
        </thead>
        <tbody>
          {listed.map((job, index) => (
            <tr key={job.name}>
              <Td sx={{ fontWeight: 600 }}>
                {job.name}
                {index === 0 ? (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontWeight: 400 }}>
                    ends last, so CI takes as long as it does
                  </Typography>
                ) : null}
              </Td>
              {PERIODS.map((period) => (
                <Td key={period.key}>
                  <BarFigure
                    ms={job[period.field]}
                    longest={longest}
                    maxWidth={BAR_WIDTH}
                    words={minutes(job[period.field])}
                    strong={period.field === 'dayMs'}
                  />
                </Td>
              ))}
            </tr>
          ))}
        </tbody>
      </ScrollTable>
    </FigureCard>
  );
}
