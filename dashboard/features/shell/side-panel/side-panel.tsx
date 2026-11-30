'use client';

import { createPortal } from 'react-dom';
import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import { usePhone } from '../../../lib/appearance/use-phone';
import { useBackGesture } from './back-gesture';
import { SidePanelContext, usePanelContainer, useSidePanel, useSidePanelState, type Panel } from './use-side-panel';

/** The width of the panel's column beside the page. */
export const SIDE_PANEL_WIDTH = 400;

const TITLES: Record<Panel['kind'], string> = { planner: 'Planner', brief: 'Brief' };

export function SidePanelProvider({ children }: { children: ReactNode }): ReactElement {
  const state = useSidePanelState();
  useBackGesture(state.panel !== null, usePhone(), state.close);
  return <SidePanelContext.Provider value={state}>{children}</SidePanelContext.Provider>;
}

/** The panel itself: a column on the right of the page, a full-screen sheet on a phone. */
export function SidePanelHost(): ReactElement | null {
  const phone = usePhone();
  const { panel, close } = useSidePanel();
  const { setContainer } = usePanelContainer();
  if (panel === null) {
    return null;
  }
  const body = (
    <>
      {phone ? null : <Toolbar />}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          px: 2,
          minHeight: 56,
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Typography variant="subtitle1" component="h2" sx={{ flex: 1, fontWeight: 600 }}>
          {TITLES[panel.kind]}
        </Typography>
        <IconButton aria-label="Close panel" onClick={close} sx={{ width: 40, height: 40 }}>
          <CloseIcon />
        </IconButton>
      </Box>
      <Box ref={setContainer} sx={{ flex: 1, minHeight: 0, overflow: 'auto' }} />
    </>
  );
  const paper = {
    bgcolor: 'background.paper',
    display: 'flex',
    flexDirection: 'column',
    width: phone ? '100%' : SIDE_PANEL_WIDTH,
    maxWidth: '100%',
  } as const;
  return phone ? (
    <Drawer anchor="right" open onClose={close} slotProps={{ paper: { sx: paper, 'aria-label': TITLES[panel.kind] } }}>
      {body}
    </Drawer>
  ) : (
    <Drawer variant="permanent" anchor="right" slotProps={{ paper: { sx: paper, 'aria-label': TITLES[panel.kind] } }}>
      {body}
    </Drawer>
  );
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
