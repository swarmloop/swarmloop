import type { ReactElement } from 'react';
import type { OverviewRun } from '@contract/api';
import { etaWords, TAKES_LONGER } from '@contract/views/eta';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { usePhone } from '../../../../lib/appearance/use-phone';
import { localTime, money, when } from '../../../../lib/format/format';
import { figureSx } from '../format';

function doneAbout({ etaAt, takesLonger }: { etaAt: string | null; takesLonger: boolean }): string {
  if (takesLonger) return etaWords(TAKES_LONGER, localTime).text;
  return etaAt === null ? 'no estimate yet' : `done about ${localTime(etaAt)}`;
}

function Money({ usd }: { usd: number }): ReactElement {
  return (
    <Box component="span" sx={{ ...figureSx, color: 'secondary.main' }}>
      {money(usd)}
    </Box>
  );
}

/** One top-level run that works now; an epic lists its tasks and its own spend. */
export function RunCard({ run }: { run: OverviewRun }): ReactElement {
  const phone = usePhone();
  return (
    <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1, minWidth: 0 }}>
      <Box
        component={Link}
        href={`/runs/${encodeURIComponent(run.key)}` as Route}
        sx={{ display: 'inline-flex', alignItems: 'center', minHeight: phone ? 40 : undefined, maxWidth: '100%' }}
      >
        <Typography noWrap>{run.title}</Typography>
      </Box>
      <Typography variant="body2" color="text.secondary">
        {`${run.key} · ${run.kind === 'epic' ? `Epic · ${run.taskCount} tasks` : 'Task'}`}
      </Typography>
      <Typography variant="body2" sx={{ color: 'info.main' }}>
        {`Started ${when(run.startedAt)} · ${doneAbout(run)}`}
      </Typography>
      <Typography variant="body2">
        {'Spent so far '}
        <Money usd={run.usd} />
      </Typography>
      {run.kind === 'epic' ? (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, mt: 0.5, p: 0 }}>
          {run.tasks.map((task) => (
            <Typography key={task.key} component="li" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              {`${task.title} · ${task.doing} · `}
              <Money usd={task.usd} />
              {` · ${doneAbout(task)}`}
            </Typography>
          ))}
          <Typography component="li" variant="body2" color="text.secondary">
            {'Epic itself (planning, research, merging) '}
            <Money usd={run.ownUsd} />
          </Typography>
        </Box>
      ) : null}
    </Box>
  );
}
