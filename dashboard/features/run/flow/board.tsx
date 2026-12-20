'use client';

import type { ReactElement } from 'react';
import { useRef } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { usePhone } from '../../../lib/appearance/use-phone';
import { phaseLabel } from '../../../lib/format/phase-label';

import type { CheckCommandView, FlowView } from '@contract/api';
import type { StateReason } from '@contract/states/run-state';
import { withReport } from '../status/phases';
import { StepCard } from './step-card';
import { ReturnLines } from './return-lines';
import { railWidth, returnRoutes, topHeight } from './return-route';
import { useBoardLayout } from './use-board-layout';

export function FlowBoard({
  phases,
  returns,
  selected,
  onSelect,
  checkCommands = [],
  stateReason = null,
}: {
  phases: FlowView['phases'];
  returns: FlowView['returns'];
  selected: string | null;
  onSelect: (name: string) => void;
  /** The commands of the latest checks attempt: the checks card shows how far they are. */
  checkCommands?: CheckCommandView[];
  /** Why the run waits: it says what a waiting current step waits for. */
  stateReason?: StateReason | null;
}): ReactElement {
  const phone = usePhone();
  const columns = Math.max(phases.length, 1);
  const root = useRef<HTMLDivElement>(null);
  const layout = useBoardLayout(root, phases, phone, returns.length);
  const routes = layout ? returnRoutes(layout, returns) : [];
  const room = returns.length === 0 ? {} : phone ? { pr: `${railWidth(returns.length)}px` } : {};
  // flow-root keeps the room above the grid inside the board: its margin must not collapse through the board.
  return (
    <Paper
      data-testid="board-card"
      elevation={0}
      sx={{ mt: 4, p: 2, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}
    >
      <Box ref={root} sx={{ position: 'relative', display: 'flow-root', ...room }}>
        <ReturnLines returns={returns} routes={routes} phone={phone} />
        <Box
          data-phase-grid=""
          sx={{
            ...(returns.length > 0 && !phone ? { mt: `${topHeight(returns.length)}px` } : {}),
            display: 'grid',
            gridTemplateColumns: phone ? 'minmax(0, 1fr)' : `repeat(${columns}, minmax(0, 1fr))`,
            gap: 1.5,
          }}
        >
          {phases.map((phase) => (
            <Box key={phase.phase} data-phase={phase.phase} sx={{ minWidth: 0 }}>
              <Typography
                variant="overline"
                color="text.secondary"
                sx={{ display: 'block', letterSpacing: '0.06em', lineHeight: 1.3, mb: 1.25, whiteSpace: 'nowrap' }}
              >
                {phaseLabel(phase.phase)}
              </Typography>
              <Box
                sx={phone ? { display: 'flex', gap: 0.75, overflowX: 'auto', pb: 0.5 } : { display: 'grid', gap: 0.75 }}
              >
                {withReport(phase.steps).map((step) => {
                  return (
                    <StepCard
                      key={step.name}
                      step={step}
                      active={step.name === selected}
                      phone={phone}
                      returns={returns}
                      stateReason={stateReason}
                      checkCommands={checkCommands}
                      onSelect={onSelect}
                    />
                  );
                })}
              </Box>
            </Box>
          ))}
        </Box>
      </Box>
    </Paper>
  );
}
