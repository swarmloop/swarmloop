'use client';

import type { ReactElement } from 'react';
import Link from 'next/link';
import MuiLink from '@mui/material/Link';
import { runsPath } from '../../lib/view-paths';

const linkSx = {
  overflowWrap: 'anywhere',
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: { xs: 40, md: 'auto' },
};

/** The 'see all' target of Working now: the Runs page on the active runs of the backlog the Overview shows. */
export function SeeAllLink({ backlog }: { backlog: string | null }): ReactElement {
  return (
    <MuiLink component={Link} href={runsPath('active', backlog)} sx={linkSx}>
      see all
    </MuiLink>
  );
}
