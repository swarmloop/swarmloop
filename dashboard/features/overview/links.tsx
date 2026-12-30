'use client';

import type { ReactElement } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import MuiLink from '@mui/material/Link';
import { runsPath } from '../../lib/view-paths';
import { useViewUrl } from '../../lib/view-url';

/** The Overview's own address with one word set, the other words kept. */
function useWordHref(): (word: string, value: string) => Route {
  const { pathname, words } = useViewUrl();
  return (word, value) => {
    const next = new URLSearchParams(words);
    next.set(word, value);
    return `${pathname}?${next.toString()}` as Route;
  };
}

function backlogHref(backlog: string | null): Route {
  return backlog === null ? '/backlogs' : (`/backlogs/${encodeURIComponent(backlog)}` as Route);
}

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

/** The footer: Backlog, Planner chat and All statistics, aligned right; the Planner chat opens on the selected backlog, and All backlogs (no name) opens the backlog list. */
export function Links({ backlog }: { backlog: string | null }): ReactElement {
  const hrefOf = useWordHref();
  return (
    <Box
      component="nav"
      aria-label="Links"
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        columnGap: 3,
        rowGap: 0.5,
        borderTop: 1,
        borderColor: 'divider',
        pt: 2,
      }}
    >
      <MuiLink component={Link} href={backlogHref(backlog)} sx={linkSx}>
        Backlog
      </MuiLink>
      <MuiLink component={Link} href={hrefOf('planner', '')} sx={linkSx}>
        Planner chat
      </MuiLink>
      <MuiLink component={Link} href="/stats" sx={linkSx}>
        All statistics
      </MuiLink>
    </Box>
  );
}
