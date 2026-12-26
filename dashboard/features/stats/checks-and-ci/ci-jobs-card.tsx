import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { ChecksView } from '@contract/views/stats';
import { FigureCard } from '../../../components/ui/cards/figure-card';
import { Segments } from '../../../components/ui/progress/segments';
import { minutesTenths, plural } from '../../../lib/format/format';
import { CardHead, MONO, ScrollTable, Td, Th } from './card-table';

function BarCell({ ms, longest, strong }: { ms: number | null; longest: number; strong: boolean }): ReactElement {
  const words = ms === null ? '–' : minutesTenths(ms);
  return (
    <Td>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
        <Box sx={{ flex: 1, minWidth: 80 }}>
          <Box sx={{ width: `${ms === null ? 0 : (ms / longest) * 100}%`, minWidth: 2 }}>
            <Segments
              shape="bar"
              size="thin"
              segments={[{ key: 'ran', value: 1, color: 'text.secondary', label: 'Ran', text: words }]}
            />
          </Box>
        </Box>
        <Box component="span" sx={{ fontFamily: MONO, width: 72, color: strong ? 'text.primary' : 'text.secondary' }}>
          {words}
        </Box>
      </Box>
    </Td>
  );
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
              <BarCell ms={job.dayMs} longest={longest} strong />
              <BarCell ms={job.weekMs} longest={longest} strong={false} />
            </tr>
          ))}
        </tbody>
      </ScrollTable>
    </FigureCard>
  );
}
