'use client';

import { type ReactElement, useState } from 'react';
import AddIcon from '@mui/icons-material/Add';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import Typography from '@mui/material/Typography';
import type { OverviewScope } from '@contract/api';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogChatView, BacklogItemsPart } from '@contract/backlog/chat';
import { AddRepositoryDialog } from '../add-repository-dialog';
import { BacklogDelete } from './backlog-delete';
import { RepositoryAccessMenu } from './repository-access-menu';
import { RepositoryChip } from './repository-chip';

interface BacklogHeadingProps {
  view: BacklogView;
  owner: boolean;
  onItems: (items: BacklogItemsPart) => void;
  chat: BacklogChatView;
  scope: OverviewScope;
}

/** The backlog's repositories under a divider, with the owner's way to add one, to change its access and to delete the backlog. */
export function BacklogHeading({ view, owner, onItems, chat, scope }: BacklogHeadingProps): ReactElement {
  const [adding, setAdding] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);
  return (
    <Box component="section" aria-label="Repositories" sx={{ display: 'grid', gap: 1.5, minWidth: 0 }}>
      <Divider />
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75 }}>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ mr: 0.5, letterSpacing: '0.08em', textTransform: 'uppercase' }}
        >
          Repositories
        </Typography>
        {view.repositories.map((repository) => {
          const readOnly = view.readOnly.includes(repository);
          return (
            <Box key={repository} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25 }}>
              <RepositoryChip repository={repository} readOnly={readOnly} />
              {owner ? (
                <RepositoryAccessMenu
                  backlog={view.name}
                  repository={repository}
                  readOnly={readOnly}
                  onItems={onItems}
                  onError={setAccessError}
                />
              ) : null}
            </Box>
          );
        })}
        {owner ? (
          <Chip
            size="small"
            variant="outlined"
            clickable
            icon={<AddIcon />}
            label="Repository"
            aria-label="Add a repository"
            onClick={() => setAdding(true)}
          />
        ) : null}
        {owner ? <BacklogDelete view={view} chat={chat} scope={scope} /> : null}
      </Box>
      {accessError ? <Alert severity="error">{accessError}</Alert> : null}
      {owner ? (
        <AddRepositoryDialog open={adding} view={view} onClose={() => setAdding(false)} onItems={onItems} />
      ) : null}
    </Box>
  );
}
