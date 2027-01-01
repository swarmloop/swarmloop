'use client';

import type { ReactElement } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import Box from '@mui/material/Box';
import { usePhone } from '../../lib/appearance/use-phone';
import { backlogPath } from '../../lib/endpoints/backlog-path';
import { backlogHref, useSelectedBacklog } from './use-selected-backlog';

const Items = [
  {
    label: 'Overview',
    href: (name: string | null): Route => backlogHref('/', name),
    current: /^\/$/,
  },
  {
    label: 'Runs',
    href: (name: string | null): Route => backlogHref('/runs', name),
    current: /^\/runs(\/|$)/,
  },
  {
    label: 'Backlogs',
    href: (name: string | null): Route => (name === null ? '/backlogs' : backlogPath(name)),
    current: /^\/backlogs(\/|$)/,
  },
  {
    label: 'Statistics',
    href: (name: string | null): Route => backlogHref('/stats', name),
    current: /^\/stats(\/|$)/,
  },
] as const;

/** Links between the main parts of the dashboard; the one for the current page is marked. */
export function MainNav(): ReactElement {
  const phone = usePhone();
  const pathname = usePathname();
  const { name } = useSelectedBacklog();
  return (
    <Box
      component="nav"
      aria-label="Main"
      sx={{
        display: 'flex',
        ...(phone ? { flexWrap: 'wrap', gap: 0.5 } : { flexWrap: 'nowrap', gap: 0.5, ml: { md: 1.5, lg: 3 } }),
      }}
    >
      {Items.map((item) => {
        const active = item.current.test(pathname);
        return (
          <Box
            key={item.label}
            component={Link}
            href={item.href(name)}
            aria-current={active ? 'page' : undefined}
            sx={{
              ...(phone ? { display: 'inline-flex', alignItems: 'center', minHeight: 40 } : {}),
              px: phone ? 1.5 : { md: 1, lg: 1.5 },
              whiteSpace: 'nowrap',
              py: 0.75,
              borderRadius: 1,
              textDecoration: 'none',
              color: active ? 'primary.main' : 'text.secondary',
              fontWeight: active ? 600 : 400,
              '&:hover': { bgcolor: 'action.hover' },
              '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 },
            }}
          >
            {item.label}
          </Box>
        );
      })}
    </Box>
  );
}
