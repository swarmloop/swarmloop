'use client';

import { createPortal } from 'react-dom';
import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import { usePhone } from '../../../lib/appearance/use-phone';
import { useSelectedBacklog } from '../use-selected-backlog';
import type { Panel } from './panel-url';
import { SidePanelContext, usePanelContainer, useSidePanel, useSidePanelState } from './use-side-panel';

const TITLES: Record<Panel['kind'], string> = { planner: 'Planner' };
const ABOUT: Record<Panel['kind'], string> = {
  planner: 'the backlog planner: milestones, tasks and what waits for you',
};

export function SidePanelProvider({ children }: { children: ReactNode }): ReactElement {
  const state = useSidePanelState();
  return <SidePanelContext.Provider value={state}>{children}</SidePanelContext.Provider>;
}

/** The panel itself: a temporary drawer over the page and its header, 75% of the window wide, full width on a phone. */
export function SidePanelHost(): ReactElement | null {
  const phone = usePhone();
  const { panel, close } = useSidePanel();
  const { setContainer } = usePanelContainer();
  if (panel === null) {
    return null;
  }
  return (
    <Drawer
      anchor="right"
      open
      onClose={close}
      sx={{ zIndex: (theme) => theme.zIndex.drawer + 2 }}
      slotProps={{
        paper: {
          sx: {
            bgcolor: 'background.paper',
            display: 'flex',
            flexDirection: 'column',
            width: phone ? '100%' : '75vw',
            maxWidth: '100%',
          },
          'aria-label': TITLES[panel.kind],
        },
      }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1.5,
          px: 3,
          minHeight: 64,
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <ForumOutlinedIcon color="primary" />
        <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600 }}>
          {TITLES[panel.kind]}
        </Typography>
        <TalksTo />
        <Typography variant="body2" color="text.secondary" noWrap sx={{ flex: 1, minWidth: 0 }}>
          {ABOUT[panel.kind]}
        </Typography>
        <IconButton aria-label="Close panel" onClick={close} sx={{ width: 40, height: 40 }}>
          <CloseIcon />
        </IconButton>
      </Box>
      <Box ref={setContainer} sx={{ flex: 1, minHeight: 0, overflow: 'auto' }} />
    </Drawer>
  );
}

/** The name of the backlog the planner talks to: the selected one, so the header and the chat show the same. */
function TalksTo(): ReactElement | null {
  const { name } = useSelectedBacklog();
  return name === null ? null : <Chip size="small" variant="outlined" label={name} />;
}

/** Gives the panel of one kind its content, drawn into the host while that panel is open. */
export function SidePanelSlot<K extends Panel['kind']>({
  kind,
  render,
}: {
  kind: K;
  render: (panel: Extract<Panel, { kind: K }>) => ReactNode;
}): ReactElement | null {
  const { panel } = useSidePanel();
  const { container } = usePanelContainer();
  if (panel === null || panel.kind !== kind || container === null) {
    return null;
  }
  return createPortal(render(panel as Extract<Panel, { kind: K }>), container);
}
