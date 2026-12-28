'use client';

import { useEffect, useRef, type ReactElement } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { BacklogChat, useBacklog, useBacklogChat, useBacklogs, useDecisions } from '../backlogs';
import { SidePanelSlot, useSidePanel } from '../shell';
import { BacklogSwitch } from './backlog-switch';
import { usePlannerTarget } from './use-planner-dot';

/**
 * Registers the planner in the side panel's slot.
 * The unsent text of each backlog lives here, in a ref, so it stays while the panel is closed and reopened.
 */
export function PlannerPanel(): ReactElement {
  const drafts = useRef(new Map<string, string>());
  return (
    <SidePanelSlot
      kind="planner"
      render={(panel) => (
        <PlannerContent about={panel.kind === 'planner' ? panel.about : null} drafts={drafts.current} />
      )}
    />
  );
}

function PlannerContent({ about, drafts }: { about: string | null; drafts: Map<string, string> }): ReactElement {
  const name = usePlannerTarget();
  const { backlogs, loaded } = useBacklogs();
  const { panel, openPlanner } = useSidePanel();
  const names = backlogs.map((backlog) => backlog.name);
  const opened = panel?.kind === 'planner' ? panel.backlog : null;
  const unlisted = loaded && opened !== null && !names.includes(opened);
  // A panel that names a backlog the list does not hold (a deleted one) moves to the target in its address, so the
  // header chip and the chat show the same backlog as the address does. A task of the deleted backlog stays behind.
  useEffect(() => {
    if (unlisted) openPlanner({ backlog: name, about: null }, { replace: true });
  }, [unlisted, name, openPlanner]);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, height: '100%', p: 2, minWidth: 0 }}>
      {name === null ? null : <BacklogSwitch names={names} selected={name} />}
      {name === null ? (
        <Typography color="text.secondary">There is no backlog to talk to yet.</Typography>
      ) : (
        <Chat key={name} name={name} about={about} drafts={drafts} />
      )}
    </Box>
  );
}

function Chat({
  name,
  about,
  drafts,
}: {
  name: string;
  about: string | null;
  drafts: Map<string, string>;
}): ReactElement {
  // The chat reads on its own: its events and the names of the tasks they mention come with it, no task rows.
  const { view, login, error, onItems } = useBacklog(name, null);
  const { chat, onChat } = useBacklogChat(name);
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
        drafts={drafts}
        onItems={onItems}
        onChat={onChat}
      />
    </Box>
  );
}
