'use client';

import type { ReactElement } from 'react';
import Badge from '@mui/material/Badge';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import { useBacklog } from '../backlogs';
import { useSidePanel } from '../shell';
import { lastMessageOf, usePlannerDot, usePlannerTarget } from './use-planner-dot';

/** The header's button that opens the planner panel; a dot says the backlog's chat has a message since the person last opened it. */
export function PlannerButton({ phone }: { phone: boolean }): ReactElement {
  const name = usePlannerTarget();
  return name === null ? (
    <OpenPlanner phone={phone} name={null} chatLastAt={null} />
  ) : (
    <WithChat phone={phone} name={name} />
  );
}

/** Reads the backlog's chat, which the panel reads under the same key, so the button asks for nothing more. */
function WithChat({ phone, name }: { phone: boolean; name: string }): ReactElement {
  const { chat } = useBacklog(name);
  return <OpenPlanner phone={phone} name={name} chatLastAt={lastMessageOf(chat)} />;
}

function OpenPlanner({
  phone,
  name,
  chatLastAt,
}: {
  phone: boolean;
  name: string | null;
  chatLastAt: string | null;
}): ReactElement {
  const { openPlanner } = useSidePanel();
  const { dot, markOpened } = usePlannerDot(name, chatLastAt);
  const open = (): void => {
    markOpened();
    openPlanner();
  };
  const dotLabel = dot ? ', new message' : '';
  return phone ? (
    <IconButton aria-label={`Planner${dotLabel}`} onClick={open} sx={{ width: 40, height: 40 }}>
      <Badge color="primary" variant="dot" invisible={!dot}>
        <ForumOutlinedIcon />
      </Badge>
    </IconButton>
  ) : (
    <Button aria-label={`Planner${dotLabel}`} onClick={open} startIcon={<ForumOutlinedIcon />}>
      <Badge color="primary" variant="dot" invisible={!dot} sx={{ '& .MuiBadge-badge': { right: -8 } }}>
        Planner
      </Badge>
    </Button>
  );
}
