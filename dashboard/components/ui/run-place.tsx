'use client';

import type { ReactElement } from 'react';
import Link from 'next/link';
import MuiLink from '@mui/material/Link';
import type { FlowView } from '@contract/api';
import { runPath } from '../../lib/view-paths';
import { BacklogLabel } from './backlog-label';

/** Where a run belongs, as a small link: a part's epic, or a task's backlog and milestone. */
export function RunPlace({ run }: { run: Pick<FlowView, 'parentKey' | 'backlog'> }): ReactElement | null {
  if (run.parentKey) {
    return (
      <MuiLink component={Link} href={runPath(run.parentKey)} variant="caption" sx={{ overflowWrap: 'anywhere' }}>
        {`Epic · ${run.parentKey}`}
      </MuiLink>
    );
  }
  return run.backlog ? <BacklogLabel label={run.backlog} /> : null;
}
