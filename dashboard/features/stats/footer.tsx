import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import Box from '@mui/material/Box';
import { settingsPath } from '../../lib/view-paths';

const LINKS: { label: string; href: Route }[] = [
  { label: 'Runs', href: '/runs' },
  { label: 'Backlogs', href: '/backlogs' },
  { label: 'Settings', href: settingsPath() },
  { label: 'Connections', href: '/connections' },
];

/** The readiness slot on the left and the links to the other pages on the right, in one row from md up. */
export function OverviewFooter({ children }: { children: ReactNode }): ReactElement {
  return (
    <Box
      component="footer"
      sx={{
        display: 'flex',
        flexDirection: { xs: 'column', md: 'row' },
        alignItems: { md: 'center' },
        justifyContent: 'space-between',
        gap: 1,
        typography: 'caption',
      }}
    >
      {children}
      <Box component="nav" aria-label="Pages" sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
        {LINKS.map((link) => (
          <Link key={link.href} href={link.href}>
            {link.label}
          </Link>
        ))}
      </Box>
    </Box>
  );
}
