'use client';

import { useState, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { ConfirmDialog } from '../../../../shell';
import { usePhone } from '../../../../../lib/appearance/use-phone';
import type { FlowView } from '@contract/api';
import { RunChips } from './run-chips';
import { RunFigures } from './run-figures';
import { DependencyChips } from './run-links';
import { RelaunchNote } from './relaunch-note';
import { RunStateIcon } from '../../../../../components/ui/status/state-icon';
import { PassFailureNote } from '../../../../../components/ui/pass-failure-note';
import { runWord } from '../../../../../components/ui/run-word';

export function RunHeader({
  flow,
  openMs,
  now,
  onRebase,
  onStop,
  onOpenRequirements,
}: {
  flow: FlowView;
  openMs: number;
  now: number;
  onRebase: () => Promise<void>;
  onStop: () => void;
  onOpenRequirements: () => void;
}): ReactElement {
  const phone = usePhone();
  const [rebaseOpen, setRebaseOpen] = useState(false);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <RunChips flow={flow} />
      <Box
        sx={{
          display: 'flex',
          flexDirection: phone ? 'column' : 'row',
          justifyContent: 'space-between',
          alignItems: phone ? 'stretch' : 'center',
          gap: 2,
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
          <RunStateIcon view={runWord(flow)} size={20} />
          <Tooltip title={flow.title}>
            <Button
              color="inherit"
              onClick={onOpenRequirements}
              sx={{ p: 0, minWidth: 0, textTransform: 'none', justifyContent: 'flex-start', maxWidth: '100%' }}
            >
              <Typography variant="h5" noWrap>
                {flow.title}
              </Typography>
            </Button>
          </Tooltip>
        </Box>
        {flow.actions.includes('rebase') || flow.actions.includes('stop') ? (
          <Box sx={{ display: 'flex', gap: 1, flexShrink: 0, flexWrap: phone ? 'wrap' : 'nowrap' }}>
            {flow.actions.includes('rebase') ? (
              <Button variant="outlined" onClick={() => setRebaseOpen(true)}>
                Rebase
              </Button>
            ) : null}
            {flow.actions.includes('stop') ? (
              <Button color="error" variant="outlined" onClick={onStop}>
                Stop
              </Button>
            ) : null}
          </Box>
        ) : null}
      </Box>
      <PassFailureNote failure={flow.lastPassFailure ?? null} />
      <DependencyChips flow={flow} />
      <RelaunchNote flow={flow} />
      <RunFigures flow={flow} openMs={openMs} now={now} />
      <ConfirmDialog
        open={rebaseOpen}
        title={`Rebase ${flow.key} onto its base branch?`}
        body="The branch moves onto the newest base and the merge request goes back to draft. Checks, code review and CI run again. A conflict goes to the agent."
        verb="Rebase"
        onConfirm={onRebase}
        onClose={() => setRebaseOpen(false)}
      />
    </Box>
  );
}
