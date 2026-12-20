'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { CheckCommandView, StepView } from '@contract/api';
import { skippedLast, skipKey, skipReasons } from '../../check-commands';
import { CheckCommandLine } from './check-command-line';
import type { RunFilesView } from '@contract/documents/run-files';

/** The commands of one checks visit, a line each. The repositories are group headings only when the run has more than one. */
export function CheckCommands({
  runKey,
  files,
  commands,
  visit,
  now,
}: {
  runKey: string;
  files: RunFilesView;
  commands: CheckCommandView[];
  visit: StepView['visits'][number] | undefined;
  now: number;
}): ReactElement | null {
  const reasons = skipReasons(visit?.documents);
  const repos = [...new Set(commands.map((command) => command.repo))];
  if (commands.length === 0) {
    return visit?.status === 'running' ? null : (
      <Typography color="text.secondary" sx={{ mt: 2 }}>
        This visit has no check commands.
      </Typography>
    );
  }
  return (
    <Box sx={{ mt: 2, minWidth: 0, overflowX: 'auto' }}>
      <Typography variant="overline" color="text.secondary" sx={{ display: 'block' }}>
        {`Checks of attempt ${visit?.attempt ?? 1} · ${commands.length}`}
      </Typography>
      {repos.map((repo) => (
        <Box key={repo} component="ul" aria-label={repos.length > 1 ? repo : 'Check commands'} sx={{ m: 0, p: 0 }}>
          {repos.length > 1 ? (
            <Typography
              component="li"
              sx={{ listStyle: 'none', fontFamily: 'var(--font-mono)', fontSize: 12 }}
              color="text.secondary"
            >
              {repo}
            </Typography>
          ) : null}
          {skippedLast(commands.filter((command) => command.repo === repo)).map((command) => (
            <CheckCommandLine
              key={command.index}
              runKey={runKey}
              files={files}
              command={command}
              visit={visit}
              now={now}
              skipReason={reasons[skipKey(command)]}
            />
          ))}
        </Box>
      ))}
    </Box>
  );
}
