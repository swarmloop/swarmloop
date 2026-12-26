'use client';

import type { ComponentType, ReactElement } from 'react';
import AccountTree from '@mui/icons-material/AccountTree';
import CallMerge from '@mui/icons-material/CallMerge';
import CheckCircle from '@mui/icons-material/CheckCircle';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutline';
import ChatBubbleOutline from '@mui/icons-material/ChatBubbleOutline';
import ErrorOutline from '@mui/icons-material/ErrorOutline';
import HourglassEmpty from '@mui/icons-material/HourglassEmpty';
import HighlightOff from '@mui/icons-material/HighlightOff';
import PauseCircleOutline from '@mui/icons-material/PauseCircleOutline';
import Replay from '@mui/icons-material/Replay';
import SkipNext from '@mui/icons-material/SkipNext';
import StopCircleOutlined from '@mui/icons-material/StopCircleOutlined';
import Box from '@mui/material/Box';
import type { SvgIconProps } from '@mui/material/SvgIcon';
import Tooltip from '@mui/material/Tooltip';
import type { StateIcon } from '@contract/states/run-state';
import type { StateWord } from '@contract/states/state-words';
import { NotStartedIcon } from './not-started-icon';
import { toneColor } from './tone-color';
import { WorkingIcon } from './working-icon';

function ListWorkingIcon(props: SvgIconProps): ReactElement {
  return <WorkingIcon large {...props} />;
}

const ICONS: Record<StateIcon, ComponentType<SvgIconProps>> = {
  working: ListWorkingIcon,
  person: ChatBubbleOutline,
  paused: PauseCircleOutline,
  retrying: Replay,
  subtasks: AccountTree,
  queued: CallMerge,
  pending: HourglassEmpty,
  'not-started': NotStartedIcon,
  failed: ErrorOutline,
  stopped: StopCircleOutlined,
  ready: CheckCircleOutline,
  merged: CheckCircle,
  closed: HighlightOff,
  skipped: SkipNext,
};

/**
 * The icon of a state in its tone's color. The word, and the tip when there is one, are the tooltip and the label.
 * With `dot` the mark is a solid dot of the tone, as the run page draws a waiting run.
 */
export function RunStateIcon({
  view,
  size = 18,
  dot = false,
}: {
  view: StateWord;
  size?: number;
  dot?: boolean;
}): ReactElement {
  const Icon = ICONS[view.icon];
  const label = view.tip ? `${view.word}: ${view.tip}` : view.word;
  return (
    <Tooltip title={label}>
      {dot ? (
        <Box
          role="img"
          aria-label={label}
          sx={{ width: 10, height: 10, mx: '4px', borderRadius: '50%', bgcolor: toneColor(view.tone), flexShrink: 0 }}
        />
      ) : (
        <Icon
          titleAccess={label}
          aria-label={label}
          sx={{ fontSize: size, color: toneColor(view.tone), flexShrink: 0 }}
        />
      )}
    </Tooltip>
  );
}
