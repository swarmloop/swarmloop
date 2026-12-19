'use client';

import { type ReactElement, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import PauseIcon from '@mui/icons-material/Pause';
import Typography from '@mui/material/Typography';
import type { OverviewBlock, OverviewMilestonePick, OverviewScope } from '@contract/api';
import type { BacklogView } from '@contract/backlog/backlog';
import { milestoneWork } from '@contract/steps/milestone-work';
import { Segments } from '../../../components/ui/progress/segments';
import { acceptMilestone, pauseBacklog, runMilestone, unpauseBacklog } from '../../../lib/endpoints/backlog-endpoints';
import { hoursMinutes, money } from '../../../lib/format/format';
import { toneColor } from '../../../components/ui/status/tone-color';
import { WorkingIcon } from '../../../components/ui/status/working-icon';
import { ConfirmDialog } from '../../shell';
import { MERGE_MODE_WORDS } from './merge-mode-words';

interface StateCardProps {
  name: string;
  /** The picked milestone; null is All milestones, which has no Start and no Accept. */
  pick: OverviewMilestonePick | null;
  scope: OverviewScope;
  view: BacklogView;
  login: string | null;
  owner: boolean;
  onView: (view: BacklogView) => void;
}

function stateOf(view: BacklogView, { time }: OverviewBlock): string {
  if (view.paused) return 'Paused';
  if (time.finished) return 'Done';
  return time.startedAt === null ? 'Not started' : 'In progress';
}

const mono = { fontFamily: 'var(--font-mono)' };

/** The state of the milestone with its action, then its counts, bar, money, time left and merge mode, all as given. */
export function StateCard({ name, pick, scope, view, login, owner, onView }: StateCardProps): ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);
  const block = pick?.block ?? scope.all;
  const { tasks, time, money: spent } = block;
  const state = stateOf(view, block);

  const send = (call: () => Promise<BacklogView>, failure: string): void => {
    setBusy(true);
    setError(null);
    call()
      .then(onView)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : failure))
      .finally(() => setBusy(false));
  };

  const toggle = (): ReactElement | null => {
    if (login === null) return null;
    if (state === 'Paused') {
      return (
        <Button
          size="small"
          variant="outlined"
          disabled={busy}
          onClick={() => send(() => unpauseBacklog(name), 'resume failed')}
        >
          Resume
        </Button>
      );
    }
    if (state === 'In progress') {
      return (
        <Button
          size="small"
          variant="outlined"
          startIcon={<PauseIcon />}
          disabled={busy}
          onClick={() => send(() => pauseBacklog(name), 'pause failed')}
        >
          Pause
        </Button>
      );
    }
    return null;
  };

  return (
    <Box
      component="section"
      aria-label="Milestone state"
      sx={{
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        bgcolor: 'background.paper',
        p: 2,
        display: 'grid',
        gap: 1.5,
        minWidth: 0,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mr: 'auto' }}>
          {state === 'In progress' ? (
            <WorkingIcon sx={{ fontSize: 16, color: toneColor('working') }} aria-hidden="true" />
          ) : null}
          <Typography variant="subtitle2" component="h2">
            {state}
          </Typography>
        </Box>
        {toggle()}
        {state === 'Not started' && owner && pick?.status === 'proposed' ? (
          <Button
            size="small"
            variant="contained"
            disabled={busy}
            onClick={() => send(() => runMilestone(view.name, pick.number), 'The start was refused.')}
          >
            Start
          </Button>
        ) : null}
        {owner && pick?.status === 'active' ? (
          <Button
            size="small"
            variant="outlined"
            aria-label={`Accept M${pick.number}`}
            disabled={!milestoneWork(view, pick.number).done}
            onClick={() => setAccepting(true)}
          >
            Accept
          </Button>
        ) : null}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1 }}>
        <Typography component="span" sx={{ ...mono, fontSize: '2rem', lineHeight: 1.1 }}>
          {tasks.merged}
        </Typography>
        <Typography component="span" variant="body2" color="text.secondary">
          {`of ${tasks.total} merged · ${tasks.running} running`}
        </Typography>
      </Box>
      <Segments
        shape="bar"
        label="Tasks"
        segments={[
          { key: 'merged', value: tasks.merged, color: 'success.main', label: 'merged' },
          { key: 'running', value: tasks.running, color: 'var(--chart-active)', label: 'running' },
          { key: 'waiting', value: tasks.waiting, color: 'action.disabled', label: 'waiting' },
        ]}
      />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 3, rowGap: 0.5 }}>
        <Typography variant="body2" color="text.secondary">
          <Typography component="span" variant="body2" sx={{ ...mono, color: 'secondary.main' }}>
            {money(spent.total.usd)}
          </Typography>
          {' so far'}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {time.leftMs === null ? (
            (time.noEstimate ?? 'no estimate')
          ) : (
            <>
              {'about '}
              <Typography component="span" variant="body2" color="text.primary" sx={{ fontWeight: 600 }}>
                {hoursMinutes(time.leftMs)}
              </Typography>
              {' left'}
            </>
          )}
        </Typography>
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5 }}>
        {MERGE_MODE_WORDS[view.mergeMode]}
      </Typography>
      {error ? (
        <Alert severity="error" role="alert">
          {error}
        </Alert>
      ) : null}
      {owner && pick?.status === 'active' ? (
        <ConfirmDialog
          open={accepting}
          title={`Accept M${pick.number}?`}
          body="The milestone closes and the next queued one starts. This cannot be undone."
          verb="Accept milestone"
          tone="primary"
          onConfirm={async () => onView(await acceptMilestone(view.name, pick.number))}
          onClose={() => setAccepting(false)}
        />
      ) : null}
    </Box>
  );
}
