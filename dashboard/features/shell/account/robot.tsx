'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import { useRobotStrip } from '../../../lib/appearance/robot-strip';
import { usePhone } from '../../../lib/appearance/use-phone';
import { itemSx } from './item-style';

/** The Robot row of the account menu: a checked item that turns the run page's robot strip off and on. */
export function AccountRobot(): ReactElement {
  const [on, setOn] = useRobotStrip();
  const phone = usePhone();
  return (
    <MenuItem role="menuitemcheckbox" aria-checked={on} tabIndex={-1} onClick={() => setOn(!on)} sx={itemSx(phone)}>
      <Box component="span" sx={{ flex: 1 }}>
        Robot
      </Box>
      <Switch
        size="small"
        checked={on}
        readOnly
        aria-hidden
        tabIndex={-1}
        inputProps={{ tabIndex: -1 }}
        sx={{ pointerEvents: 'none' }}
      />
    </MenuItem>
  );
}
