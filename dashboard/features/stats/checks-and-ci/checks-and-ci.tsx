'use client';

import type { ReactElement } from 'react';
import Typography from '@mui/material/Typography';
import { ChecksCard } from './checks-card';
import { CiJobsCard } from './ci-jobs-card';
import { TimeCard } from './time-card';
import { TuningsCard } from './tunings-card';
import { useChecks } from './use-checks';

/** The Checks and CI tab of the backlog chosen in the header: the four cards, or one sentence saying why there are none. */
export function ChecksAndCi({ backlog }: { backlog: string | null }): ReactElement | null {
  const view = useChecks(backlog);
  if (backlog === null) {
    return <Typography color="text.secondary">Choose a backlog in the header to see its checks and CI.</Typography>;
  }
  if (view === null) return null;
  if (view.time.week.runs === 0) {
    return (
      <Typography color="text.secondary">
        No finished runs in the last 7 days. The figures fill in when a run of this backlog finishes.
      </Typography>
    );
  }
  return (
    <>
      <TimeCard view={view} />
      <TuningsCard view={view} />
      <ChecksCard view={view} />
      <CiJobsCard view={view} />
    </>
  );
}
