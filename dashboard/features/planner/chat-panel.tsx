'use client';

import type { ReactElement } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { BacklogChat, useBacklog, useBacklogs, useDecisions } from '../backlogs';
import { SidePanelSlot } from '../shell';
import { BacklogSwitch } from './backlog-switch';
import { usePlannerTarget } from './use-planner-dot';

/** Registers the planner in the side panel's slot. */
export function PlannerPanel(): ReactElement {
  return (
    <SidePanelSlot
      kind="planner"
      render={(panel) => <PlannerContent about={panel.kind === 'planner' ? panel.about : null} />}
    />
  );
}

function PlannerContent({ about }: { about: string | null }): ReactElement {
  const name = usePlannerTarget();
  const { backlogs } = useBacklogs();
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, height: '100%', p: 2, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography variant="h6" component="h2" sx={{ flex: 1, minWidth: 0 }} noWrap>
          {name ?? 'No backlog'}
        </Typography>
        {name === null ? null : <BacklogSwitch names={backlogs.map((backlog) => backlog.name)} selected={name} />}
      </Box>
      {name === null ? (
        <Typography color="text.secondary">There is no backlog to talk to yet.</Typography>
      ) : (
        <Chat name={name} about={about} />
      )}
    </Box>
  );
}

function Chat({ name, about }: { name: string; about: string | null }): ReactElement {
  const { view, chat, login, error, onView, onChat } = useBacklog(name);
  const decisions = useDecisions(name) ?? [];
  if (error) {
    return <Alert severity="error">{error}</Alert>;
  }
  if (!view || !chat) {
    return <Box aria-busy="true" sx={{ flex: 1 }} />;
  }
  return (
    <Box sx={{ flex: 1, minHeight: 0 }}>
      <BacklogChat
        view={view}
        chat={chat}
        decisions={decisions}
        login={login}
        about={about}
        onView={onView}
        onChat={onChat}
      />
    </Box>
  );
}
