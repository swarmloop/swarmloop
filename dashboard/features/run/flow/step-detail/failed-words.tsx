'use client';

import type { ReactElement } from 'react';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { FlowView } from '@contract/api';
import { tabWords, runPath } from '../../../../lib/view-paths';
import { useViewUrl } from '../../../../lib/view-url';

/** The step that holds the whole end of a failed run, and what the link to it says. */
function linkWords(step: string): string {
  return step === 'pipeline' ? 'Open CI' : 'Open the output';
}

/**
 * What a failed run says of its end: the line, how many lines of the whole it leaves out, and the link to the step that
 * holds the whole. It never shows the log. Draws nothing for a run with no failure.
 */
export function FailedWords({ flow }: { flow: FlowView }): ReactElement | null {
  const { go } = useViewUrl();
  const { failure } = flow;
  if (!failure) return null;
  const left = failure.leftOut;
  return (
    <>
      <Typography sx={{ mt: 1, fontSize: 13, fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' }}>
        {failure.line}
      </Typography>
      <Typography sx={{ mt: 0.5, fontSize: 13, overflowWrap: 'anywhere' }} color="text.secondary">
        {left > 0 ? `${left} more ${left === 1 ? 'line is' : 'lines are'} left out. ` : null}
        <Link
          component="button"
          type="button"
          onClick={() => go({ path: runPath(flow.key, { step: flow.currentStep }), words: tabWords('output') })}
          sx={{ fontSize: 13, verticalAlign: 'baseline' }}
        >
          {linkWords(flow.currentStep)}
        </Link>
      </Typography>
    </>
  );
}
