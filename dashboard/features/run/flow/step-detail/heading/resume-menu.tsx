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
import { usePhone } from '../../../../../lib/appearance/use-phone';

/** The mark of the heading row of the step, which the menu spans on a phone. */
export const STEP_HEADING_MARK = 'data-step-heading';

/**
 * The menu of the step: Resume with what pressing it does, for a wait that something other than the person moves on.
 * It opens under its button and scrolls with the page, so it never stands away from the button.
 * On a phone it opens under the heading row of the step and is as wide as that row, so it stays inside the step card.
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
  const phone = usePhone();
  const row = phone ? (anchor?.closest(`[${STEP_HEADING_MARK}]`) ?? null) : null;
  const placeAt = row ?? anchor;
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
        anchorEl={placeAt}
        placement="bottom-start"
        modifiers={[
          { name: 'offset', options: { offset: [0, 8] } },
          // The menu stays under its button, over the page below it, instead of flipping above it near the screen's foot.
          { name: 'flip', enabled: false },
        ]}
        sx={{ zIndex: 'modal', ...(row ? { width: row.clientWidth } : {}) }}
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
              width: row ? '100%' : 360,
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
                sx={{
                  minHeight: { xs: 40, md: 'auto' },
                  display: 'block',
                  whiteSpace: 'normal',
                  '&.Mui-selected, &.Mui-selected:hover': { bgcolor: 'surface.selected' },
                }}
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
