'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import { RunPlace } from '../../../../../components/ui/run-place';
import { usePhone } from '../../../../../lib/appearance/use-phone';
import type { FlowView } from '@contract/api';
import { RunDelivery } from './run-delivery';
import { RunLinks } from './run-links';

/** The merge commit of each merged repository that has a link; the short sha is code. */
function mergeCommits(merge: FlowView['merge']): { repo: string; sha: string; url: string }[] {
  return Object.entries(merge && 'merged' in merge ? merge.merged : {}).flatMap(([repo, fact]) =>
    fact.sha && fact.url ? [{ repo, sha: fact.sha, url: fact.url }] : [],
  );
}

/** The line over the title: where the run belongs (a part's epic, or a task's backlog and milestone), what the task fixes, the repositories, the run key, the workspace and the links. */
export function RunChips({ flow }: { flow: FlowView }): ReactElement {
  const phone = usePhone();
  const chipWhole = phone ? { flexShrink: 0, '& .MuiChip-label': { overflow: 'visible', textOverflow: 'clip' } } : {};
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.75 }}>
      <RunPlace run={flow} />
      {flow.backlog?.fixesMain ? (
        <Chip
          size="small"
          variant="outlined"
          color="error"
          label="fixes the red main"
          sx={{ height: 22, fontSize: 12, ...chipWhole }}
        />
      ) : null}
      {flow.projects.map((project) => (
        <Chip
          key={project}
          size="small"
          variant="outlined"
          label={project}
          sx={{ height: 22, bgcolor: 'transparent', fontFamily: 'var(--font-mono)', fontSize: 12, ...chipWhole }}
        />
      ))}
      <Box
        component="span"
        sx={{ fontFamily: 'var(--font-mono)', fontSize: 13, color: 'text.secondary', overflowWrap: 'anywhere' }}
      >
        {flow.key}
      </Box>
      {flow.workspace === 'removed' ? (
        <Chip
          size="small"
          variant="outlined"
          label="workspace removed"
          sx={{ height: 22, fontSize: 12, ...chipWhole }}
        />
      ) : null}
      <RunLinks mergeRequests={flow.mergeRequests} commits={mergeCommits(flow.merge)} />
      <RunDelivery delivery={flow.delivery} />
    </Box>
  );
}
