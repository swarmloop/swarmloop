import type { ReactElement } from 'react';
import type { FlowView } from '@contract/api';
import { CheckCommands } from '../../step-detail/check-commands';
import { StepChart } from '../../step-detail/step-chart';
import { StepNotice } from '../../step-detail/step-notice';
import { StepImages } from '../../step-detail/images/step-images';
import { StepLoading } from '../../step-detail/parts';
import { FinishedSummary } from '../header/finished-summary';
import { SubtasksTab } from './subtasks-tab';
import { TabBody } from './tab-body';
import type { StepScope } from './step-scope';

/** Why the step came back, what it runs now, its images, its check commands and its resources. It reads only the step view and its watch. */
export function StatusTab({
  flow,
  scope,
  now,
  restartedAt,
}: {
  flow: FlowView;
  /** The chosen step; null when the run has none, as a finished run. */
  scope: StepScope | null;
  now: number;
  /** When the server restarted while this step's agent kept running; set only during that wait. */
  restartedAt?: string;
}): ReactElement | null {
  if (!scope) {
    return flow.status === 'done' ? (
      <FinishedSummary flow={flow} tasks={<SubtasksTab flow={flow} now={now} revision={null} />} />
    ) : null;
  }
  const { loaded } = scope;
  return (
    <TabBody loading={scope.loading} error={scope.error} retry={scope.retry} skeleton={<StepLoading />}>
      {loaded ? (
        <>
          <StepNotice
            returnWords={scope.run.returnWords}
            restartedAt={loaded.facts.restartWait ? restartedAt : undefined}
            interruption={loaded.visit?.interruption}
          />
          <StepImages files={flow.files} step={scope.step} />
          <StepChart
            visit={loaded.visit}
            total={loaded.commands !== undefined}
            restarted={loaded.facts.restartWait}
            filesRemoved={loaded.view.filesRemoved}
          />
          {loaded.commands ? (
            <CheckCommands
              runKey={flow.key}
              files={flow.files}
              commands={loaded.commands}
              visit={loaded.visit}
              now={now}
            />
          ) : null}
        </>
      ) : null}
    </TabBody>
  );
}
