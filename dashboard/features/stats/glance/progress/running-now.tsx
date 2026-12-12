import type { ReactElement } from 'react';
import type { OverviewView } from '@contract/api';
import Link from 'next/link';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { usePhone } from '../../../../lib/appearance/use-phone';
import { Placeholders } from '../sections/section-state';
import { RunCard } from './run-card';

/** Running now: the top-level runs that work, the latest first, and a link to the rest. */
export function RunningNow({ running }: { running: OverviewView['running'] | undefined }): ReactElement {
  const phone = usePhone();
  return (
    <Box component="section" aria-label="Running now" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography variant="subtitle2" component="h2">
        Running now
      </Typography>
      {running === undefined ? (
        <Placeholders count={3} height={120} testId="running-now-placeholder" grid={false} />
      ) : running.runs.length === 0 ? (
        <Typography color="text.secondary">Nothing running</Typography>
      ) : (
        <>
          {running.runs.map((run) => (
            <RunCard key={run.key} run={run} />
          ))}
          {running.more > 0 ? (
            <Box
              component={Link}
              href="/"
              sx={{ display: 'inline-flex', alignItems: 'center', minHeight: phone ? 40 : undefined }}
            >
              {`and ${running.more} more`}
            </Box>
          ) : null}
        </>
      )}
    </Box>
  );
}
