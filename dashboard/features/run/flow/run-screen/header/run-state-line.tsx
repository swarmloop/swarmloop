'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { RunStateIcon } from '../../../../../components/ui/status/state-icon';
import { toneColor } from '../../../../../components/ui/status/tone-color';
import { PassFailureNote } from '../../../../../components/ui/pass-failure-note';
import { runWord } from '../../../../../components/ui/run-word';
import type { FlowView } from '@contract/api';
import { AfterLinks, DependencyChips } from './run-links';
import { RelaunchNote } from './relaunch-note';

/** `implement, attempt 6`: the step the run is at and how often it has run. */
function stepWords(flow: FlowView): string {
  const attempts = flow.phases.flatMap((phase) => phase.steps).find((step) => step.name === flow.currentStep)?.attempts;
  return attempts ? `${flow.currentStep}, attempt ${attempts}` : flow.currentStep;
}

/** The state of the run: its icon and word, the step, what it waits for, the dependencies and the notes. */
export function RunStateLine({ flow }: { flow: FlowView }): ReactElement {
  const word = runWord(flow);
  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
          <Box sx={{ display: 'flex', color: toneColor(word.tone) }}>
            <RunStateIcon view={word} dot={flow.state === 'waiting'} />
          </Box>
          <Typography variant="body2" sx={{ fontWeight: 500 }}>
            {word.word}
            {flow.brief.planned ? <AfterLinks waitsFor={flow.dependsOn.filter((run) => !run.merged)} /> : null}
          </Typography>
        </Box>
        <Typography variant="body2" color="text.secondary">
          {`· ${stepWords(flow)}`}
        </Typography>
        <PassFailureNote failure={flow.lastPassFailure ?? null} />
      </Box>
      <DependencyChips flow={flow} />
      <RelaunchNote flow={flow} />
    </Box>
  );
}
