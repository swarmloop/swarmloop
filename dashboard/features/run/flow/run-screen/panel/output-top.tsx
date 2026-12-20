import type { ReactElement } from 'react';
import ErrorOutline from '@mui/icons-material/ErrorOutline';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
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

/** What the step's events say before the transcript: its first problem. */
export function OutputTop({
  problem,
  problemCount,
}: {
  /** The `eventId` of the first problem the step recorded. */
  problem: string | null;
  problemCount: number;
}): ReactElement | null {
  if (!problem) {
    return null;
  }
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, mt: 1.5, fontSize: 13 }}>
      <ProblemLink problem={problem} count={problemCount} />
    </Box>
  );
}
