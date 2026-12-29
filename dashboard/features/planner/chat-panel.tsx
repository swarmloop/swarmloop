'use client';

import { useEffect, useRef, type ReactElement } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { BacklogChat, useBacklog, useBacklogChat, useBacklogs, useDecisions } from '../backlogs';
import { SidePanelSlot, useSelectedBacklog, useSidePanel } from '../shell';

/**
 * Registers the planner in the side panel's slot, on the selected backlog.
 * The unsent text of each backlog lives here, in a ref, so it stays while the panel is closed and reopened.
 * A task chip belongs to the backlog it was opened on: when the selected backlog changes and the chip is not the task
 * of the page on screen, the chip leaves the address, so another backlog's chat does not show it.
 */
export function PlannerPanel(): ReactElement {
  const drafts = useRef(new Map<string, string>());
  const { name } = useSelectedBacklog();
  const { panel, task, openPlanner } = useSidePanel();
  const talked = useRef<{ name: string; about: string | null } | null>(null);
  useEffect(() => {
    if (name === null || panel === null) return;
    const before = talked.current;
    talked.current = { name, about: panel.about };
    const moved = before !== null && before.name !== name;
    if (moved && panel.about !== null && panel.about === before.about && panel.about !== task) {
      openPlanner({ about: null }, { replace: true });
    }
  }, [name, panel, task, openPlanner]);
  return (
    <SidePanelSlot
      kind="planner"
      render={(open) => <PlannerContent about={open.kind === 'planner' ? open.about : null} drafts={drafts.current} />}
    />
  );
}

function PlannerContent({ about, drafts }: { about: string | null; drafts: Map<string, string> }): ReactElement {
  const { name } = useSelectedBacklog();
  const { backlogs, loaded } = useBacklogs();
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, height: '100%', p: 2, minWidth: 0 }}>
      {loaded && backlogs.length === 0 ? (
        <Typography color="text.secondary">There is no backlog to talk to yet.</Typography>
      ) : name === null ? (
        <Box aria-busy="true" sx={{ flex: 1 }} />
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
