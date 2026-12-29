'use client';

import type { ReactElement } from 'react';
import Badge from '@mui/material/Badge';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import { useSelectedBacklog, useSidePanel } from '../shell';
import { usePlannerDot } from './use-planner-dot';

/** The header's button that opens the planner panel; a dot says the backlog's chat has a message since the person last opened it. */
export function PlannerButton({ phone }: { phone: boolean }): ReactElement {
  const { name } = useSelectedBacklog();
  return <OpenPlanner phone={phone} name={name} />;
}

function OpenPlanner({ phone, name }: { phone: boolean; name: string | null }): ReactElement {
  const { openPlanner } = useSidePanel();
  const { dot, markOpened } = usePlannerDot(name);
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
