import type { ReactElement } from 'react';
import ErrorOutline from '@mui/icons-material/ErrorOutline';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import { duration } from '../../../../../lib/format/format';
import { problemId } from '../../../transcript/cards/problem-card';
import { problemsLabel } from '../../../transcript/feed';

/** The link that scrolls to the first problem card of the step. */
function ProblemLink({ problem, count }: { problem: string; count: number }): ReactElement {
  return (
    <Link
      href={`#${problemId(problem)}`}
      onClick={(event) => {
        event.preventDefault();
        document.getElementById(problemId(problem))?.scrollIntoView({ block: 'center' });
      }}
      sx={{ fontSize: 13, color: 'error.main', display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
    >
      <ErrorOutline sx={{ fontSize: 16 }} />
      {problemsLabel(count)}
    </Link>
  );
}

/** What the step's events say before the transcript: its first problem, and the slowest server command before the visit. */
export function OutputTop({
  problem,
  problemCount,
  slowestPrepared,
}: {
  /** The `eventId` of the first problem the step recorded. */
  problem: string | null;
  problemCount: number;
  slowestPrepared: { command: string; ms: number } | null;
}): ReactElement | null {
  if (!problem && !slowestPrepared) {
    return null;
  }
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, mt: 1.5, fontSize: 13 }}>
      {problem ? <ProblemLink problem={problem} count={problemCount} /> : null}
      {slowestPrepared ? (
        <Box component="span" sx={{ color: 'text.secondary' }}>
          {`slowest before the attempt: ${slowestPrepared.command} ${duration(slowestPrepared.ms)}`}
        </Box>
      ) : null}
    </Box>
  );
}
