'use client';

import type { ReactElement } from 'react';
import Link from 'next/link';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { money } from '../../../../lib/format/format';
import type { Route } from 'next';
import { DONE_SHOWN, type DoneLatelyItem } from '@contract/views/overview/done';
import { backlogPath } from '../../../../lib/endpoints/backlog-path';
import { runWord } from '../../../../components/ui/run-word';
import { RunStateIcon } from '../../../../components/ui/status/state-icon';
import { longDuration } from '../format';
import { LoadFailed, Placeholders, sectionState } from './section-state';
import { useDoneLately } from './use-done-lately';

function hrefOf(item: DoneLatelyItem): Route {
  return 'run' in item.link ? (`/runs/${encodeURIComponent(item.link.run)}` as Route) : backlogPath(item.link.backlog);
}

/** What the line says of its size: a task, or an epic with the number of its tasks. */
function kindWords(item: DoneLatelyItem): string {
  if (item.kind === 'task') {
    return 'task';
  }
  return `epic of ${item.tasks} ${item.tasks === 1 ? 'task' : 'tasks'}`;
}

function fixesWords(fixes: number): string {
  return fixes === 1 ? '1 fix' : `${fixes} fixes`;
}

function DoneLine({ item }: { item: DoneLatelyItem }): ReactElement {
  const view = runWord(item.run);
  return (
    <Box component="li" sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 0.5 }}>
      <Box
        component={Link}
        href={hrefOf(item)}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          flex: 1,
          minWidth: 0,
          color: 'inherit',
          textDecoration: 'none',
        }}
      >
        <RunStateIcon view={view} />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography noWrap>{item.title}</Typography>
          <Typography noWrap variant="body2" color="text.secondary">
            {`${item.key} · ${kindWords(item)}`}
          </Typography>
        </Box>
        <Typography variant="body2" color="text.secondary">
          {money(item.usd)}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {longDuration(item.durationMs)}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {fixesWords(item.fixes)}
        </Typography>
      </Box>
      {item.mergeRequest ? (
        <a href={item.mergeRequest} target="_blank" rel="noreferrer">
          Merge request
        </a>
      ) : null}
    </Box>
  );
}

/** The last five finished top-level items, one line each. */
export function DoneLately(): ReactElement {
  const { items: lines, loaded, failed } = useDoneLately();
  const state = sectionState({ loaded, failed });
  return (
    <Box component="section" aria-label="Done lately" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography variant="subtitle2" component="h2">
        Done lately
      </Typography>
      {state === 'loading' ? (
        <Placeholders count={DONE_SHOWN} height={32} testId="done-placeholder" grid={false} />
      ) : null}
      {state === 'failed' ? <LoadFailed what="what got done" /> : null}
      {state === 'ready' && lines.length === 0 ? (
        <Typography color="text.secondary">Nothing done yet</Typography>
      ) : null}
      {state === 'ready' && lines.length > 0 ? (
        <Box sx={{ overflowX: 'auto' }} data-testid="done-scroll">
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, minWidth: { xs: 560, md: 0 } }}>
            {lines.map((item) => (
              <DoneLine key={item.key} item={item} />
            ))}
          </Box>
        </Box>
      ) : null}
    </Box>
  );
}
