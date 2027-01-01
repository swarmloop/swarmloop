'use client';

import { type ReactElement, useState } from 'react';
import CheckIcon from '@mui/icons-material/Check';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import ListItemIcon from '@mui/material/ListItemIcon';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { usePhone } from '../../lib/appearance/use-phone';
import { useSelectedBacklog } from './use-selected-backlog';

const MENU_ID = 'backlog-picker-menu';

/** The header's backlog switch: a button with the selected backlog's name that opens the list of backlog names. */
export function BacklogPicker({ onNewBacklog }: { onNewBacklog: () => void }): ReactElement {
  const phone = usePhone();
  const { name, backlogs, select } = useSelectedBacklog();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = anchor !== null;
  const close = (): void => setAnchor(null);
  // With no name shown, the button keeps its name through its label; `No backlog` is the text only when there are none.
  const unnamed = name === null && backlogs.length > 0;
  return (
    <>
      <Button
        variant="outlined"
        color="inherit"
        aria-label={unnamed ? 'Backlog' : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? MENU_ID : undefined}
        endIcon={open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
        onClick={(event) => setAnchor(event.currentTarget)}
        sx={{
          minHeight: phone ? 40 : undefined,
          minWidth: phone ? 0 : 120,
          maxWidth: phone ? 180 : 320,
          justifyContent: 'space-between',
          borderColor: open ? 'primary.main' : 'divider',
          '& .MuiButton-endIcon': { flexShrink: 0 },
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {name ?? (backlogs.length === 0 ? 'No backlog' : null)}
        </span>
      </Button>
      <Menu
        id={MENU_ID}
        anchorEl={anchor}
        open={open}
        onClose={close}
        slotProps={{ paper: { sx: { minWidth: 320, mt: 0.5 } } }}
      >
        {backlogs.map((entry) => (
          <MenuItem
            key={entry.backlog}
            selected={entry.backlog === name}
            onClick={() => {
              close();
              select(entry.backlog);
            }}
            sx={{ minHeight: 40, '&.Mui-selected': { bgcolor: 'surface.selected' } }}
          >
            {entry.backlog}
            {entry.backlog === name ? (
              <ListItemIcon sx={{ ml: 'auto', pl: 2, minWidth: 0 }}>
                <CheckIcon fontSize="small" />
              </ListItemIcon>
            ) : null}
          </MenuItem>
        ))}
        {backlogs.length > 0 ? <Divider component="li" /> : null}
        <MenuItem
          onClick={() => {
            close();
            onNewBacklog();
          }}
          sx={{ minHeight: 40, color: 'primary.main' }}
        >
          + New backlog
        </MenuItem>
      </Menu>
    </>
  );
}
