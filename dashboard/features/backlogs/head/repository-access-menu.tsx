'use client';

import { type ReactElement, useState } from 'react';
import CheckBoxIcon from '@mui/icons-material/CheckBox';
import CheckBoxOutlineBlankIcon from '@mui/icons-material/CheckBoxOutlineBlank';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { setRepositoryAccess } from '../../../lib/endpoints/backlog-endpoints';

interface RepositoryAccessMenuProps {
  backlog: string;
  repository: string;
  readOnly: boolean;
  onItems: (items: BacklogItemsPart) => void;
  /** Receives the reason of a refused change, or null when a new choice starts. */
  onError: (message: string | null) => void;
}

/**
 * MUI sets the item's minimum height to auto from sm up and its icon column to 36 px. Both are set here, from the item's
 * own sx, since the item's rules win over those of the icon.
 */
const ITEM = { minHeight: { xs: 40, sm: 40 }, '& .MuiListItemIcon-root': { minWidth: 0, mr: 1.5 } };

/** The owner's button after a repository chip: a menu with one checkable item, Read only. No confirm: it can be changed back. */
export function RepositoryAccessMenu({
  backlog,
  repository,
  readOnly,
  onItems,
  onError,
}: RepositoryAccessMenuProps): ReactElement {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  const choose = (): void => {
    setAnchor(null);
    onError(null);
    setRepositoryAccess(backlog, { repository, readOnly: !readOnly })
      .then((answer) => onItems(answer))
      .catch((cause: unknown) => onError(cause instanceof Error ? cause.message : 'repository access failed'));
  };

  return (
    <>
      <IconButton
        size="small"
        aria-label={`Access of ${repository}`}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={(event) => setAnchor(event.currentTarget)}
        sx={{ minWidth: { xs: 40, md: 'auto' }, minHeight: { xs: 40, md: 'auto' } }}
      >
        <MoreVertIcon fontSize="small" />
      </IconButton>
      <Menu
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { variant: 'outlined', sx: { minWidth: '10.5rem' } } }}
      >
        <MenuItem role="menuitemcheckbox" aria-checked={readOnly} onClick={choose} sx={ITEM}>
          <ListItemIcon>
            {readOnly ? (
              <CheckBoxIcon fontSize="small" color="primary" />
            ) : (
              <CheckBoxOutlineBlankIcon fontSize="small" />
            )}
          </ListItemIcon>
          <ListItemText slotProps={{ primary: { variant: 'body2' } }}>Read only</ListItemText>
        </MenuItem>
      </Menu>
    </>
  );
}
