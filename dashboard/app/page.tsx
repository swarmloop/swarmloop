'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import Link from 'next/link';
import {
  Links,
  MilestoneHeading,
  MoneyTiles,
  ScopeCounts,
  SeeAllLink,
  SentBack,
  StateChips,
  TaskRing,
  TimeBlock,
  useScope,
  WorkingNow,
} from '../features/overview';
import { BacklogSwitch } from '../components/ui/progress/backlog-switch';
import { MilestoneSwitch } from '../components/ui/progress/milestone-switch';
import { useLiveBridge } from '../features/shell';
import { plural } from '../lib/format/format';
import { Placeholders, useOverview } from '../features/stats';
import { HOSTS } from './login/hosts';

/** The page lays its blocks out by the width of its own area, so the side panel's narrowed area stacks like a phone. */
const PAGE_SX = {
  containerType: 'inline-size',
  typography: 'body2',
  '& .overview-heading': {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: 2,
    alignItems: 'start',
  },
  '@container (min-width: 900px)': {
    '& .overview-heading': { gridTemplateColumns: 'minmax(0, 1fr) auto' },
  },
  '& *': { overflowWrap: 'anywhere' },
} as const;

function EmptyState(): ReactElement {
  return (
    <Box>
      <Typography variant="body2" color="text.secondary">
        No runs yet. New run, top right, starts one.
      </Typography>
      <Button component={Link} href="/connections" variant="outlined" size="small" sx={{ mt: 1 }}>
        {`Connect ${Object.values(HOSTS)
          .map((host) => host.label)
          .join(' or ')}`}
      </Button>
    </Box>
  );
}

export default function HomePage(): ReactElement {
  const loaded = useLiveBridge((snapshot) => snapshot.loaded);
  // The same counts as the run list's switch, so a subtask is never counted on its own.
  const all = useLiveBridge((snapshot) => snapshot.counts.all);
  const view = useOverview('all');
  const { scope, milestone, setBacklog, setMilestone } = useScope(view?.scopes ?? []);
  const block = milestone?.block ?? scope?.all ?? null;
  const ready = view !== undefined;

  return (
    <Box sx={PAGE_SX}>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
        {ready ? null : <Placeholders count={4} height={96} testId="overview-placeholder" grid={false} />}
        {ready && view && scope && block ? (
          <>
            <BacklogSwitch scopes={view.scopes} selected={scope} onSelect={setBacklog} />
            <MilestoneSwitch scope={scope} selected={milestone} onSelect={setMilestone} />
            <Box className="overview-heading">
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <MilestoneHeading scope={scope} milestone={milestone} />
                <StateChips scope={scope} />
                <ScopeCounts tasks={block.tasks} />
              </Box>
              <Box sx={{ width: 210, maxWidth: '100%' }}>
                <TaskRing tasks={block.tasks} />
              </Box>
            </Box>
            <TimeBlock time={block.time} />
            <MoneyTiles money={block.money} />
            <SentBack sentBack={block.sentBack} />
            <Box
              component="section"
              aria-label="Working now"
              sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}
            >
              <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1.5 }}>
                <Typography component="h2" sx={{ fontSize: '1.25rem', fontWeight: 600, letterSpacing: '-0.02em' }}>
                  Working now
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {`${scope.working.count} ${plural(scope.working.count, 'task', 'tasks')} · `}
                  <SeeAllLink />
                </Typography>
              </Box>
              <WorkingNow runs={scope.working.runs} />
            </Box>
          </>
        ) : null}
        {loaded && all === 0 ? <EmptyState /> : null}
        {ready ? <Links backlog={scope?.backlog ?? null} /> : null}
      </Box>
    </Box>
  );
}
