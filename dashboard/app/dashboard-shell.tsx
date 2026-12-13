'use client';

import type { ReactElement } from 'react';
import type { Route } from 'next';
import { usePathname, useRouter } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Drawer from '@mui/material/Drawer';
import Toolbar from '@mui/material/Toolbar';
import type { RunSummary } from '@contract/api';
import { BacklogList } from '../features/backlogs';
import { usePhone } from '../lib/appearance/use-phone';
import { ReadinessStatus, useReadiness } from '../features/readiness';
import { PlannerPanel } from '../features/planner';
import { BriefPanel } from '../features/brief';
import { NewRunDialog } from '../features/run';
import { RemoveRunDialog, RunColumn, RunHandover, RunsListProvider, useRuns } from '../features/runs';
import {
  Account,
  MainNav,
  PauseBanner,
  SIDE_PANEL_WIDTH,
  Shell,
  SidePanelHost,
  SidePanelProvider,
  useNewRun,
  useLiveActions,
  usePageHold,
  useSidePanel,
} from '../features/shell';
import { DashboardHeader } from './dashboard-header';
import { hostOf } from './login/hosts';

const DrawerWidth = 280;

export function DashboardShell({ children }: { children: React.ReactNode }): ReactElement {
  const [open, setOpen] = useState(false);
  // The login page has no runs to list and no socket to open: nobody is logged in yet.
  if (usePathname() === '/login') {
    return <>{children}</>;
  }
  return (
    <Shell onNewRun={() => setOpen(true)}>
      <SidePanelProvider>
        <DashboardFrame open={open} setOpen={setOpen}>
          {children}
        </DashboardFrame>
      </SidePanelProvider>
    </Shell>
  );
}

function menuLabelOf(pathname: string): string {
  if (pathname === '/runs') {
    return 'Open the main menu';
  }
  return /^\/backlogs(\/|$)/.test(pathname) ? 'Open the list of backlogs' : 'Open the list of runs';
}

function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function DashboardFrame({
  children,
  open,
  setOpen,
}: {
  children: React.ReactNode;
  open: boolean;
  setOpen: (open: boolean) => void;
}): ReactElement {
  const pathname = usePathname();
  const router = useRouter();
  const list = useRuns();
  const { runs, counts, loaded, listing, now, error, retry, connected, removeRun } = list;
  const { showList } = useLiveActions();
  const openNewRun = useNewRun();
  const { contentRef, minHeight, hold } = usePageHold();
  const { blocker } = useReadiness();
  const [pendingRemove, setPendingRemove] = useState<RunSummary | null>(null);
  const matched = pathname.match(/^\/runs\/([^/]+)/)?.[1] ?? '';
  const selected = decodePart(matched);

  const onBacklogs = /^\/backlogs(\/|$)/.test(pathname);
  const onRunsPage = pathname === '/runs';
  const phone = usePhone();
  // On the Runs page the drawer is temporary at every width: the page itself is the list.
  const temporary = phone || onRunsPage;
  const { panel } = useSidePanel();
  const [listOpen, setListOpen] = useState(false);
  // A link in the drawer (the main nav, the account menu) opens another page: the list must not cover it.
  useEffect(() => setListOpen(false), [pathname]);
  const backlogSelected = decodePart(pathname.match(/^\/backlogs\/([^/]+)/)?.[1] ?? '');

  async function confirmRemove(): Promise<void> {
    if (!pendingRemove) {
      return;
    }
    await removeRun(pendingRemove.key);
    if (selected === pendingRemove.key) {
      router.push('/');
    }
  }

  function openRun(key: string): void {
    hold();
    setListOpen(false);
    router.push(`/runs/${key}` as Route, { scroll: false });
  }

  return (
    <RunsListProvider value={{ ...list, showList, askRemove: setPendingRemove, openRun }}>
      <Suspense fallback={null}>
        <RunHandover selected={selected} onOpen={openRun} />
      </Suspense>
      <DashboardHeader
        connected={connected}
        blocker={blocker}
        onNewRun={openNewRun}
        onMenu={() => setListOpen(true)}
        phone={phone}
        showMenu={temporary}
        menuLabel={menuLabelOf(pathname)}
      />
      <Drawer
        variant={temporary ? 'temporary' : 'permanent'}
        open={temporary ? listOpen : undefined}
        onClose={() => setListOpen(false)}
        sx={{
          width: DrawerWidth,
          flexShrink: 0,
          '& .MuiDrawer-paper': {
            width: DrawerWidth,
            boxSizing: 'border-box',
            bgcolor: 'background.paper',
            borderRight: 1,
            borderColor: 'divider',
            display: 'flex',
            flexDirection: 'column',
          },
        }}
      >
        <Toolbar />
        {temporary ? (
          <Box sx={{ px: 2, py: 1, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
            <MainNav />
            <ReadinessStatus />
          </Box>
        ) : null}
        <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {onBacklogs ? (
            <BacklogList
              selected={backlogSelected}
              onPick={() => {
                hold();
                setListOpen(false);
              }}
            />
          ) : onRunsPage ? null : (
            <Suspense fallback={null}>
              <RunColumn
                runs={runs}
                counts={counts}
                selected={selected}
                now={now}
                loaded={loaded}
                listing={listing}
                error={error}
                onRetry={retry}
                onOpen={openRun}
                onRemove={setPendingRemove}
              />
            </Suspense>
          )}
        </Box>
        <Box sx={{ borderTop: 1, borderColor: 'divider' }}>
          <Account hostOf={hostOf} needsAttention={blocker !== null} />
        </Box>
      </Drawer>
      <Box
        component="main"
        sx={{
          ml: temporary ? 0 : `${DrawerWidth}px`,
          mr: phone || panel === null ? 0 : `${SIDE_PANEL_WIDTH}px`,
          minHeight,
          minWidth: 0,
        }}
      >
        <Toolbar />
        <PauseBanner />
        <Box ref={contentRef} sx={{ px: { xs: 2, md: 4 }, py: 3, maxWidth: 1180, minWidth: 0 }}>
          {children}
        </Box>
      </Box>
      <SidePanelHost />
      <PlannerPanel />
      <BriefPanel />
      <RemoveRunDialog run={pendingRemove} onClose={() => setPendingRemove(null)} onConfirm={confirmRemove} />
      <NewRunDialog
        open={open}
        onClose={() => setOpen(false)}
        onCreated={(key) => {
          setOpen(false);
          router.push(`/runs/${key}` as Route);
        }}
      />
    </RunsListProvider>
  );
}
