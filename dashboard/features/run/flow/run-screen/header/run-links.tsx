'use client';

import type { ReactElement } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import OpenInNew from '@mui/icons-material/OpenInNew';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { FlowView, RunDependencyChip } from '@contract/api';

/** The merge requests of a run and the merge commit of each merged repository that has a link. */
export function RunLinks({
  mergeRequests,
  commits,
}: {
  mergeRequests: FlowView['mergeRequests'];
  commits: { repo: string; sha: string; url: string }[];
}): ReactElement | null {
  if (mergeRequests.length === 0 && commits.length === 0) {
    return null;
  }
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5 }}>
      {mergeRequests.map((request) => (
        <MuiLink
          key={request.url}
          href={request.url}
          target="_blank"
          rel="noreferrer"
          variant="body2"
          sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
        >
          {`${request.repo} · ${request.state}`}
          <OpenInNew sx={{ fontSize: 14 }} />
        </MuiLink>
      ))}
      {commits.map((commit) => (
        <MuiLink
          key={commit.repo}
          href={commit.url}
          target="_blank"
          rel="noreferrer"
          variant="body2"
          title={`Merge commit in ${commit.repo}`}
          sx={{ fontFamily: 'var(--font-mono)' }}
        >
          {commit.sha.slice(0, 7)}
        </MuiLink>
      ))}
    </Box>
  );
}

/** `after f95, f96`: the runs a planned run still waits for, each a link to its run. */
export function AfterLinks({ waitsFor }: { waitsFor: RunDependencyChip[] }): ReactElement | null {
  if (waitsFor.length === 0) {
    return null;
  }
  return (
    <>
      {' · after '}
      {waitsFor.map((run, index) => (
        <span key={run.key}>
          {index > 0 ? ', ' : null}
          <MuiLink component={Link} href={`/runs/${run.key}` as Route} color="inherit">
            {run.slug}
          </MuiLink>
        </span>
      ))}
    </>
  );
}

/** A label with the chips of the runs it names, each linked to its run; a merged run is muted. */
export function DependencyGroup({ label, runs }: { label: string; runs: RunDependencyChip[] }): ReactElement {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      {runs.map((run) => (
        <Chip
          key={run.key}
          component={Link}
          href={`/runs/${run.key}` as Route}
          clickable
          size="small"
          label={run.slug}
          variant={run.merged ? 'outlined' : 'filled'}
          color={run.merged ? 'default' : 'warning'}
          sx={run.merged ? { opacity: 0.6 } : undefined}
        />
      ))}
    </Box>
  );
}

/** The `Depends on` and `Needed by` groups of chips; a merged run is muted. Each group is left out when empty. */
export function DependencyChips({ flow }: { flow: FlowView }): ReactElement | null {
  const groups = [
    { label: 'Depends on', runs: flow.dependsOn },
    { label: 'Needed by', runs: flow.neededBy },
  ].filter((group) => group.runs.length > 0);
  if (groups.length === 0) {
    return null;
  }
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 1, mt: 2 }}>
      {groups.map((group) => (
        <DependencyGroup key={group.label} label={group.label} runs={group.runs} />
      ))}
    </Box>
  );
}
