'use client';

import type { ReactElement } from 'react';
import type { Route } from 'next';
import { usePathname, useRouter } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Drawer from '@mui/material/Drawer';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import type { RunSummary } from '@contract/api';
import { MilestonePanel, NewMilestoneDialog } from '../features/backlogs';
import { TOP_STRIP_OFFSET } from '../lib/appearance/top-strip';
import { usePhone } from '../lib/appearance/use-phone';
import { ReadinessProvider, ReadinessStatus, useReadiness } from '../features/readiness';
import { PlannerPanel } from '../features/planner';
import { NewRunDialog } from '../features/run';
import { RemoveRunDialog, RunColumn, RunHandover, RunsListProvider, useRuns } from '../features/runs';
import {
  Account,
  MainNav,
  PauseBanner,
  Shell,
  SidePanelHost,
  SidePanelProvider,
  useLiveActions,
  useNewRun,
  usePageHold,
} from '../features/shell';
import { runPath } from '../lib/view-paths';
import { useViewUrl } from '../lib/view-url';
import { DashboardHeader } from './dashboard-header';
import { hostOf } from './login/hosts';

const DrawerWidth = 360;

export function DashboardShell({ children }: { children: React.ReactNode }): ReactElement {
  const [open, setOpen] = useState(false);
  // The login page has no runs to list and no socket to open: nobody is logged in yet.
  if (usePathname() === '/login') {
    return <>{children}</>;
  }
  return (
    <Shell onNewRun={() => setOpen(true)}>
      <ReadinessProvider>
        <SidePanelProvider>
          <DashboardFrame open={open} setOpen={setOpen}>
            {children}
          </DashboardFrame>
        </SidePanelProvider>
      </ReadinessProvider>
    </Shell>
  );
}

function menuLabelOf(pathname: string): string {
  return /^\/backlogs(\/|$)/.test(pathname) ? 'Open the list of milestones' : 'Open the list of runs';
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
  const { now, error, retry, connected, removeRun, removeNotice, removeError } = list;
  const { showList } = useLiveActions();
  const openNewRun = useNewRun();
  const { contentRef, minHeight, hold } = usePageHold();
  const { blocker } = useReadiness();
  const [pendingRemove, setPendingRemove] = useState<RunSummary | null>(null);
  const matched = pathname.match(/^\/runs\/([^/]+)/)?.[1] ?? '';
  const selected = decodePart(matched);
  // A removal that ends after a while leaves the page of the run it removed only if that run is still the one open.
  const selectedNow = useRef(selected);
  useEffect(() => {
    selectedNow.current = selected;
  }, [selected]);

  const onBacklogs = /^\/backlogs(\/|$)/.test(pathname);
  const phone = usePhone();
  const [listOpen, setListOpen] = useState(false);
  // The new milestone dialog is drawn here, not in the drawer, which draws its contents again when the width crosses 900 px.
  const [makingIn, setMakingIn] = useState<string | null>(null);
  // A link in the drawer (the main nav, the account menu) opens another page: the list must not cover it.
  useEffect(() => setListOpen(false), [pathname]);
  // A run's address names no backlog: an old `in` word on it is taken out, with no history entry.
  const { words, replace } = useViewUrl();
  const onRun = matched !== '';
  const hasInWord = words.has('in');
  useEffect(() => {
    if (onRun && hasInWord) replace({ words: { in: null } });
  }, [onRun, hasInWord, replace]);

  async function confirmRemove(): Promise<void> {
    if (!pendingRemove) {
      return;
    }
    const key = pendingRemove.key;
    await removeRun(key, () => {
      if (selectedNow.current === key) {
        router.push('/');
      }
    });
  }

  function openRun(key: string): void {
    hold();
    setListOpen(false);
    router.push(runPath(key), { scroll: false });
  }

  return (
    <RunsListProvider value={{ ...list, showList, askRemove: setPendingRemove, openRun }}>
      <Suspense fallback={null}>
        <RunHandover selected={selected} onOpen={openRun} />
      </Suspense>
      <DashboardHeader
        connected={connected}
        onMenu={() => setListOpen(true)}
        phone={phone}
        showMenu={phone}
        menuLabel={menuLabelOf(pathname)}
      />
      <Drawer
        variant={phone ? 'temporary' : 'permanent'}
        open={phone ? listOpen : undefined}
        onClose={() => setListOpen(false)}
        sx={{ width: DrawerWidth, flexShrink: 0 }}
        slotProps={{
          paper: {
            sx: {
              width: DrawerWidth,
              top: TOP_STRIP_OFFSET,
              height: `calc(100% - ${TOP_STRIP_OFFSET})`,
              boxSizing: 'border-box',
              bgcolor: 'surface.panel',
              borderRight: 1,
              borderColor: 'divider',
              display: 'flex',
              flexDirection: 'column',
            },
          },
        }}
      >
        <Toolbar />
        {phone ? (
          <Box sx={{ px: 2, py: 1, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
            <MainNav />
            <ReadinessStatus />
          </Box>
        ) : null}
        {removeNotice ? (
          <Typography variant="body2" sx={{ px: 2, py: 1 }}>
            {removeNotice}
          </Typography>
        ) : null}
        {removeError ? (
          <Typography color="error" variant="body2" role="alert" sx={{ px: 2, py: 1 }}>
            {removeError}
          </Typography>
        ) : null}
        <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {onBacklogs ? (
            <MilestonePanel
              onNew={setMakingIn}
              onPick={() => {
                hold();
                setListOpen(false);
              }}
            />
          ) : (
            <Suspense fallback={null}>
              <RunColumn
                selected={selected}
                now={now}
                error={error}
                onRetry={retry}
                onNew={openNewRun}
                newBlockedBy={blocker?.action}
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
          ml: phone ? 0 : `${DrawerWidth}px`,
          pt: TOP_STRIP_OFFSET,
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
      <RemoveRunDialog run={pendingRemove} onClose={() => setPendingRemove(null)} onConfirm={confirmRemove} />
      {makingIn === null ? null : (
        <NewMilestoneDialog
          backlog={makingIn}
          onClose={() => setMakingIn(null)}
          onMade={() => {
            hold();
            setListOpen(false);
          }}
        />
      )}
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
