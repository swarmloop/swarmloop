'use client';

import { type ReactElement, useState } from 'react';
import AddIcon from '@mui/icons-material/Add';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import Typography from '@mui/material/Typography';
import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import type { BacklogView } from '@contract/backlog/backlog';
import { mainWords, stateWords } from '../../../components/ui/progress/scope-words';
import { AddRepositoryDialog } from '../add-repository-dialog';
import { RepositoryChip } from './repository-chip';

interface BacklogHeadingProps {
  /** The picked milestone; null is All milestones, which shows the backlog's name and no goal. */
  pick: OverviewMilestonePick | null;
  scope: OverviewScope;
  view: BacklogView;
  owner: boolean;
  onView: (view: BacklogView) => void;
}

/** The milestone's title and goal (the backlog's name for All milestones), three chips and, under a divider, the backlog's repositories. */
export function BacklogHeading({ pick, scope, view, owner, onView }: BacklogHeadingProps): ReactElement {
  const [adding, setAdding] = useState(false);
  return (
    <Box component="section" aria-label="Milestone heading" sx={{ display: 'grid', gap: 1.5, minWidth: 0 }}>
      <Typography
        variant="h5"
        component="h1"
        sx={{ overflowWrap: 'anywhere', fontSize: { xs: '1.75rem', md: '2.5rem' }, lineHeight: 1.1 }}
      >
        {pick === null ? view.name : pick.title}
      </Typography>
      {pick === null ? null : (
        <Typography
          color="text.secondary"
          sx={{
            overflowWrap: 'anywhere',
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }}
        >
          {pick.goal}
        </Typography>
      )}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
        <Chip size="small" label={stateWords(scope.state)} />
        <Chip size="small" label={`${(pick?.block ?? scope.all).tasks.running} running`} />
        <Chip size="small" label={mainWords(scope.main)} />
      </Box>
      <Divider />
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75 }}>
        <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>
          Repositories
        </Typography>
        {view.repositories.map((repository) => (
          <RepositoryChip key={repository} repository={repository} />
        ))}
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
      </Box>
      {owner ? (
        <AddRepositoryDialog open={adding} view={view} onClose={() => setAdding(false)} onView={onView} />
      ) : null}
    </Box>
  );
}
