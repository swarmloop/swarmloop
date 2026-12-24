import type { ReactElement } from 'react';
import type { OverviewRun } from '@contract/api';
import { TAKES_LONGER } from '@contract/views/eta';
import type { RunEta } from '@contract/views/eta';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { usePhone } from '../../../../lib/appearance/use-phone';
import { etaText } from '../../../../lib/format/eta-words';
import { localTime, money, when } from '../../../../lib/format/format';
import { useNow } from '../../../../lib/format/use-now';
import { figureSx } from '../format';

/** `done about <time>` while the run's estimate has time left; the words of etaText once it takes longer than usual or is past its end. */
function doneAbout({ etaAt, takesLonger }: { etaAt: string | null; takesLonger: boolean }, now: number): string {
  if (etaAt === null && !takesLonger) return 'no estimate yet';
  const eta: RunEta = takesLonger || etaAt === null ? TAKES_LONGER : { leftMs: Date.parse(etaAt) - now, doneAt: etaAt };
  const words = etaText(eta, now);
  return words.leftMs === null || etaAt === null ? words.text : `done about ${localTime(etaAt)}`;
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
  const now = useNow();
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
        {`Started ${when(run.startedAt)} · ${doneAbout(run, now)}`}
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
              {` · ${doneAbout(task, now)}`}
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
