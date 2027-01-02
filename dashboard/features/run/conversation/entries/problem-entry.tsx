import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import type { FlowView } from '@contract/api';
import { failedTitle } from '@contract/states/wait-titles';
import { heldByPlanner } from '@contract/states/waits';
import { ciInfra, resumeLabel } from '../../../../lib/ci-infra';
import { FailedWords } from '../../flow/step-detail/failed-words';
import { plainText } from '../words';
import { ProblemCard } from './problem-card';

const List = ({ lines }: { lines: string[] }): ReactElement => (
  <Box component="ul" sx={{ fontFamily: 'var(--font-mono)', fontSize: 13, pl: 2, my: 1 }}>
    {lines.map((line) => (
      <li key={line}>{line}</li>
    ))}
  </Box>
);

/**
 * A failed or blocked step: why in plain words, the CI jobs and paths it names, and Resume. A failed run shows the words of
 * its Status card, with its line and no log. Resume is on the card only when no planner holds the run; else it is in the step menu.
 */
export function ProblemEntry({ flow, onResume }: { flow: FlowView; onResume: () => void }): ReactElement {
  const infra = ciInfra(flow);
  const failed = flow.state === 'failed';
  const reason = infra ? plainText(infra.reason) : flow.reason && !failed ? plainText(flow.reason) : null;
  const held = heldByPlanner(flow.state, flow.stateReason);
  return (
    <ProblemCard
      title={failed ? failedTitle(flow.stateReason?.code) : undefined}
      sentence={plainText(flow.sentence)}
      reason={reason}
      preformatted={infra !== null}
      resume={
        flow.actions.includes('resume') && !held
          ? { label: resumeLabel(flow.stateReason?.code), disabled: flow.resume !== 'ready', onClick: onResume }
          : undefined
      }
    >
      {failed ? <FailedWords flow={flow} /> : null}
      {infra ? <List lines={infra.jobs} /> : null}
      {flow.paths.length > 0 ? <List lines={flow.paths.map((item) => `${item.repo}/${item.path}`)} /> : null}
    </ProblemCard>
  );
}
