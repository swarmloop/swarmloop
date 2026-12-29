'use client';

import { type ReactElement, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import type { RepositoryMainView } from '@contract/views/repository-main';
import { getRepositoryMain } from '../../../lib/endpoints/backlog-endpoints';
import { WorkingIcon } from '../../../components/ui/status/working-icon';

/** Per state of a main: what the chip says for a screen reader, a note after the name and its dot's colour. */
const STATES: Record<RepositoryMainView['state'], { said: string; note?: string; color: string }> = {
  green: { said: 'main is green', color: 'success.main' },
  pending: { said: 'main is running', color: 'var(--chart-active)' },
  red: { said: 'main is red', color: 'error.main' },
  none: { said: 'no CI', note: 'no CI', color: 'var(--swarmloop-skipped)' },
};

function MainDot({ state }: { state: RepositoryMainView['state'] }): ReactElement {
  if (state === 'pending') {
    return <WorkingIcon sx={{ color: `${STATES.pending.color} !important`, fontSize: 10 }} />;
  }
  return (
    <Box
      component="span"
      data-testid="main-dot"
      sx={{ width: 8, height: 8, ml: 1, borderRadius: '50%', bgcolor: STATES[state].color, flexShrink: 0 }}
    />
  );
}

/** One repository of a backlog with the state of its main; a failed read leaves a neutral chip. A read-only one says so. */
export function RepositoryChip({
  repository,
  readOnly = false,
}: {
  repository: string;
  readOnly?: boolean;
}): ReactElement {
  const [main, setMain] = useState<RepositoryMainView | null>(null);

  useEffect(() => {
    let cancelled = false;
    getRepositoryMain(repository)
      .then((view) => {
        if (!cancelled) {
          setMain(view);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMain(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [repository]);

  const state = main ? STATES[main.state] : null;
  const link = main?.url
    ? { component: 'a', href: main.url, clickable: true, target: '_blank', rel: 'noreferrer' }
    : {};
  const label = [repository, readOnly ? 'read only' : null, state?.note].filter(Boolean).join(' · ');
  const base = state ? `${repository}: ${state.said}` : repository;

  return (
    <Chip
      size="small"
      variant="outlined"
      label={label}
      aria-label={readOnly ? `${base}, read only` : base}
      icon={main ? <MainDot state={main.state} /> : undefined}
      sx={{ fontFamily: 'var(--font-mono)' }}
      {...link}
    />
  );
}
