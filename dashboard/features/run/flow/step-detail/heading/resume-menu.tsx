'use client';

import type { ReactElement } from 'react';
import { useState } from 'react';
import MoreVert from '@mui/icons-material/MoreVert';
import ClickAwayListener from '@mui/material/ClickAwayListener';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import MenuList from '@mui/material/MenuList';
import Paper from '@mui/material/Paper';
import Popper from '@mui/material/Popper';
import Typography from '@mui/material/Typography';

/** The space the menu keeps from the screen's edges: the page margin and the step card's own padding. */
const SCREEN_EDGE = 32;

/**
 * The menu of the step: Resume with what pressing it does, for a wait that something other than the person moves on.
 * It opens under its button and scrolls with the page, so it never stands away from the button.
 */
export function ResumeMenu({
  label,
  tip,
  effect,
  onResume,
}: {
  label: string;
  tip: string;
  effect?: string;
  onResume: () => void;
}): ReactElement {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = anchor !== null;
  return (
    <>
      <IconButton
        size="small"
        aria-label="Step menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => setAnchor(open ? null : event.currentTarget)}
        sx={{ border: 1, borderColor: open ? 'primary.main' : 'divider', borderRadius: 1 }}
      >
        <MoreVert fontSize="small" />
      </IconButton>
      <Popper
        open={open}
        anchorEl={anchor}
        placement="bottom-start"
        modifiers={[
          { name: 'offset', options: { offset: [0, 8] } },
          // The menu stays under its button, over the page below it, instead of flipping above it near the screen's foot.
          { name: 'flip', enabled: false },
          // On a phone it shifts left to stay inside the step card, which sits two steps in from the screen's edges.
          { name: 'preventOverflow', options: { padding: SCREEN_EDGE } },
        ]}
        sx={{ zIndex: 'modal' }}
      >
        <ClickAwayListener
          onClickAway={(event) => {
            if (!anchor?.contains(event.target as Node)) setAnchor(null);
          }}
        >
          <Paper
            elevation={0}
            sx={{
              border: 1,
              borderColor: 'divider',
              width: `min(360px, calc(100vw - ${2 * SCREEN_EDGE + 10}px))`,
              overflow: 'hidden',
            }}
          >
            <MenuList
              autoFocusItem
              onKeyDown={(event) => {
                if (event.key === 'Escape') setAnchor(null);
              }}
            >
              <MenuItem
                selected
                title={tip}
                sx={{ minHeight: { xs: 40, md: 'auto' }, display: 'block', whiteSpace: 'normal' }}
                onClick={() => {
                  setAnchor(null);
                  onResume();
                }}
              >
                <Typography sx={{ fontSize: 14, fontWeight: 600 }}>{label}</Typography>
                {effect ? <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>{effect}</Typography> : null}
              </MenuItem>
            </MenuList>
          </Paper>
        </ClickAwayListener>
      </Popper>
    </>
  );
}
