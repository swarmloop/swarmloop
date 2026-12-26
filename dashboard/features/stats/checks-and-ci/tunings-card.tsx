import type { ReactElement } from 'react';
import Link from 'next/link';
import Box from '@mui/material/Box';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { ChecksCiMedians, ChecksView } from '@contract/views/stats';
import { FigureCard } from '../../../components/ui/cards/figure-card';
import { plural } from '../../../lib/format/format';
import { runPath } from '../../../lib/view-paths';
import { CardHead, MONO, ScrollTable, Td, Th } from './card-table';

function mergedWords(iso: string): string {
  const options = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
  return new Intl.DateTimeFormat('en-GB', options).format(new Date(iso)).replace(',', '');
}

/** `59 → 50 min`: the earlier figure without its unit, the later one in full. */
function BeforeAfter({ before, after }: { before: number | null; after: number | null }): ReactElement {
  const minutes = (ms: number | null): string => (ms === null ? '–' : String(Math.floor(ms / 60_000)));
  return (
    <Box component="span" sx={{ fontFamily: MONO }}>
      <Box component="span" sx={{ color: 'text.secondary' }}>
        {minutes(before)}
      </Box>
      {' → '}
      <Box component="span" sx={{ fontWeight: 500 }}>
        {after === null ? '–' : `${minutes(after)} min`}
      </Box>
    </Box>
  );
}

function pair(before: ChecksCiMedians, after: ChecksCiMedians, key: keyof ChecksCiMedians): ReactElement {
  return <BeforeAfter before={before[key]} after={after[key]} />;
}

/** The merged tunings, newest first, with the median time of a run 24 hours before and after each. */
export function TuningsCard({ view }: { view: ChecksView }): ReactElement {
  return (
    <FigureCard component="section" aria-label="Tunings">
      <CardHead title="Tunings">
        What was changed to make checks and CI faster, and the median time of a run before and after it. Each opens its
        task.
      </CardHead>
      {view.tunings.length === 0 ? (
        <Typography variant="body2">No tuning has merged yet.</Typography>
      ) : (
        <ScrollTable label="Tunings">
          <thead>
            <tr>
              <Th name="Merged" />
              <Th name="What changed" />
              <Th name="Checks per run" note="24 h before → 24 h after" />
              <Th name="CI per run" note="24 h before → 24 h after" />
              <Th name="Runs after" />
            </tr>
          </thead>
          <tbody>
            {view.tunings.map((tuning) => (
              <tr key={tuning.key}>
                <Td sx={{ fontFamily: MONO, color: 'text.secondary', whiteSpace: 'nowrap' }}>
                  {mergedWords(tuning.mergedAt)}
                </Td>
                <Td sx={{ width: '44%', minWidth: 220 }}>
                  <MuiLink component={Link} href={runPath(tuning.key)}>
                    {tuning.title}
                  </MuiLink>
                </Td>
                <Td sx={{ whiteSpace: 'nowrap' }}>{pair(tuning.before, tuning.after, 'checksMs')}</Td>
                <Td sx={{ whiteSpace: 'nowrap' }}>{pair(tuning.before, tuning.after, 'ciMs')}</Td>
                <Td sx={{ fontFamily: MONO }}>{tuning.runsAfter}</Td>
              </tr>
            ))}
          </tbody>
        </ScrollTable>
      )}
      {view.olderTunings > 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {view.olderTunings} older {plural(view.olderTunings, 'tuning is', 'tunings are')} not shown.
        </Typography>
      ) : null}
    </FigureCard>
  );
}
