'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import Link from 'next/link';
import type { OverviewBlock, OverviewMilestonePick } from '@contract/api';
import {
  MoneyTiles,
  ScopeCounts,
  SentBack,
  StarStrip,
  TimeBlock,
  useOverviewBacklog,
  useScope,
  WorkingNow,
} from '../features/overview';
import { MilestoneHeading } from '../components/ui/milestone/heading';
import { MilestoneProgress } from '../components/ui/milestone/progress';
import { MilestoneActions } from '../features/backlogs';
import { ReadinessLine } from '../features/readiness';
import { useLiveBridge } from '../features/shell';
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
    '& .overview-heading': { gridTemplateColumns: 'minmax(0, 1fr) 360px' },
  },
  '& *': { overflowWrap: 'anywhere' },
} as const;

function EmptyState(): ReactElement {
  return (
    <Box>
      <Typography variant="body2" color="text.secondary">
        No runs yet. + New, at the top of the runs panel, starts one.
      </Typography>
      <Button component={Link} href="/connections" variant="outlined" size="small" sx={{ mt: 1 }}>
        {`Connect ${Object.values(HOSTS)
          .map((host) => host.label)
          .join(' or ')}`}
      </Button>
    </Box>
  );
}

/** The progress card of the selected backlog's milestone, with the actions its owner and signed-in people have; it is drawn when the backlog's view is read. */
function BacklogProgress({
  backlog,
  pick,
  block,
  paused,
}: {
  backlog: string;
  pick: OverviewMilestonePick | null;
  block: OverviewBlock;
  paused: boolean;
}): ReactElement | null {
  const { view, owner, login, onItems } = useOverviewBacklog(backlog, pick?.number ?? null);
  if (view === null) return null;
  return (
    <MilestoneProgress
      block={block}
      status={pick?.status}
      mergeMode={view.mergeMode}
      paused={paused}
      actions={
        <MilestoneActions
          view={view}
          paused={paused}
          block={block}
          pick={pick}
          owner={owner}
          login={login}
          onItems={onItems}
        />
      }
    />
  );
}

export default function HomePage(): ReactElement {
  const loaded = useLiveBridge((snapshot) => snapshot.loaded);
  // The same counts as the run list's switch, so a subtask is never counted on its own.
  const all = useLiveBridge((snapshot) => snapshot.counts.all);
  const view = useOverview();
  const { scope, milestone, setMilestone } = useScope(view?.scopes ?? []);
  const block = milestone?.block ?? scope?.all ?? null;
  const ready = view !== undefined;

  // The strip sits outside the page's box: that box is a size container, and the strip is fixed to the window.
  return (
    <>
      <StarStrip scope={scope} />
      <Box sx={PAGE_SX}>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
          <ReadinessLine />
          {ready ? null : <Placeholders count={4} height={96} testId="overview-placeholder" grid={false} />}
          {ready && view && scope && block ? (
            <>
              <Box className="overview-heading">
                <MilestoneHeading scope={scope} pick={milestone} onSelect={setMilestone} />
                {scope.backlog === null ? null : (
                  <BacklogProgress backlog={scope.backlog} pick={milestone} block={block} paused={scope.paused} />
                )}
                <Box sx={{ gridColumn: '1 / -1' }}>
                  <ScopeCounts tasks={block.tasks} />
                </Box>
              </Box>
              <TimeBlock time={block.time} paused={scope.paused} />
              <MoneyTiles money={block.money} />
              <SentBack sentBack={block.sentBack} />
              <WorkingNow
                runs={scope.working.runs.map((run) => ({ ...run, backlog: scope.backlog ?? undefined }))}
                backlog={scope.backlog}
                count={scope.working.count}
              />
            </>
          ) : null}
          {loaded && all === 0 ? <EmptyState /> : null}
        </Box>
      </Box>
    </>
  );
}
