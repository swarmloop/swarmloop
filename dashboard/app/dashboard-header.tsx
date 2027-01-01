'use client';

import { type ReactElement, useState } from 'react';
import Link from 'next/link';
import MenuIcon from '@mui/icons-material/Menu';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { NewBacklogDialog } from '../features/backlogs';
import { PlannerButton } from '../features/planner';
import { ReadinessStatus } from '../features/readiness';
import { BacklogPicker, backlogHref, MainNav, useSelectedBacklog } from '../features/shell';
import { TOP_STRIP_OFFSET } from '../lib/appearance/top-strip';

interface DashboardHeaderProps {
  connected: boolean;
  onMenu: () => void;
  phone: boolean;
  /** Shows the menu button: on a phone, and on a page whose drawer is temporary at every width. */
  showMenu: boolean;
  menuLabel: string;
}

/** The top bar: the logo, and on a desktop the main nav and readiness; on a phone the menu button. The backlog switch follows the logo. */
export function DashboardHeader({ connected, onMenu, phone, showMenu, menuLabel }: DashboardHeaderProps): ReactElement {
  const { name } = useSelectedBacklog();
  const [creating, setCreating] = useState(false);
  return (
    <AppBar
      position="fixed"
      sx={{
        top: TOP_STRIP_OFFSET,
        bgcolor: 'background.default',
        borderBottom: 1,
        borderColor: 'divider',
        zIndex: (theme) => theme.zIndex.drawer + 1,
      }}
    >
      <Toolbar>
        {showMenu ? (
          <IconButton edge="start" aria-label={menuLabel} onClick={onMenu}>
            <MenuIcon />
          </IconButton>
        ) : null}
        <Box>
          <Box
            component={Link}
            href={backlogHref('/', name)}
            aria-label="swarmloop, overview"
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 1.25,
              color: 'inherit',
              textDecoration: 'none',
              borderRadius: 1,
              '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 },
            }}
          >
            <Box component="img" src="/logo.svg" alt="" width={36} height={36} sx={{ display: 'block' }} />
            <Typography
              variant="h5"
              sx={{ fontFamily: 'var(--font-sans)', display: { xs: 'block', md: 'none', lg: 'block' } }}
            >
              swarmloop
            </Typography>
          </Box>
        </Box>
        <Typography
          aria-hidden
          color="text.disabled"
          sx={{ mx: phone ? 0.5 : 1.5, fontSize: '1.5rem', fontWeight: 300 }}
        >
          /
        </Typography>
        <BacklogPicker onNewBacklog={() => setCreating(true)} />
        <NewBacklogDialog open={creating} onClose={() => setCreating(false)} />
        {phone ? null : <MainNav />}
        <Box sx={{ flexGrow: 1 }} />
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mr: phone ? 1 : 2 }}>
          <Box
            component="span"
            role="img"
            aria-label={connected ? 'live' : 'offline'}
            sx={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              bgcolor: connected ? 'primary.main' : 'text.disabled',
              animation: connected ? 'swarmloop-pulse 1.6s ease-in-out infinite' : 'none',
            }}
          />
          {phone ? null : (
            <Typography variant="body2" color="text.secondary" sx={{ display: { xs: 'none', lg: 'block' } }}>
              {connected ? 'live' : 'offline'}
            </Typography>
          )}
        </Box>
        {phone ? null : <ReadinessStatus />}
        <PlannerButton phone={phone} />
      </Toolbar>
    </AppBar>
  );
}
