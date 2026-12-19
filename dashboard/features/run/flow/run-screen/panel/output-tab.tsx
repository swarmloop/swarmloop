import { useEffect, type ReactElement } from 'react';
import type { FlowView } from '@contract/api';
import { runPath, runViewOf } from '../../../../../lib/view-paths';
import { useViewUrl } from '../../../../../lib/view-url';
import { latestRevision } from '../../../conversation/entries/revision-marks';
import { useVisitLog } from '../../../logs/use-visit-log';
import { documentsOf, slowestPreparedOf, useStepEvidence } from '../../step-detail/data';
import { LoadEarlier } from '../../step-detail/parts';
import { StepDocuments } from '../../step-detail/step-documents';
import { OutputTop } from './output-top';
import { TabBody, TabSkeleton } from './tab-body';
import type { LoadedStep, StepScope } from './step-scope';

/** Output's own first read follows the step view's and then the events': its skeleton until both are in, its error with the Retry of the read that failed. */
function readOf(scope: StepScope, events: unknown[] | null, eventsError: string | null, retryEvents: () => void) {
  return {
    loading: scope.loading || (events === null && eventsError === null),
    error: scope.error ?? eventsError,
    retry: scope.error ? scope.retry : retryEvents,
  };
}

/** The step's transcript and documents. It reads the step's events and log when it mounts, which is when Output is first opened. */
function StepOutput({
  flow,
  scope,
  now,
  onCount,
}: {
  flow: FlowView;
  scope: StepScope;
  now: number;
  onCount: (count: number | null) => void;
}): ReactElement {
  const { pathname, go } = useViewUrl();
  const { step } = scope;
  const pathView = runViewOf(pathname);
  const check = pathView.step === step ? pathView.check : null;
  const loaded: LoadedStep | null = scope.loaded;
  const stored = useVisitLog(flow.key, step, loaded?.visit);
  const { events, eventsError, retryEvents, run, waited, problems, issues } = useStepEvidence(
    flow.key,
    step,
    loaded?.view ?? null,
    loaded?.attempt ?? 0,
  );
  useEffect(() => onCount(events?.length ?? null), [events, onCount]);
  // The latest plan change marks the added and changed items of the plan checklist.
  const planRevision = step === 'plan' ? latestRevision(flow.conversation?.revisions) : undefined;
  const shown = loaded
    ? documentsOf({
        step,
        view: loaded.view,
        visit: loaded.visit,
        latest: loaded.facts.latest,
        check,
        recorded: events !== null && events.length > 0,
        storedText: stored.text,
      })
    : null;
  return (
    <TabBody {...readOf(scope, events, eventsError, retryEvents)} skeleton={<TabSkeleton label="Loading the output" />}>
      {loaded && shown ? (
        <>
          <OutputTop
            problem={problems?.firstId ?? null}
            problemCount={problems?.count ?? 0}
            slowestPrepared={slowestPreparedOf(waited, loaded.visit, run.events)}
          />
          <LoadEarlier onTop={stored.loadEarlier}>
            <StepDocuments
              runKey={flow.key}
              events={events}
              issues={issues}
              shownChecks={shown.shownChecks}
              check={check}
              setCheck={(name) =>
                go({
                  path: runPath(flow.key, {
                    step,
                    attempt: loaded.visit?.attempt ?? loaded.facts.shownAttempt,
                    check: name,
                  }),
                })
              }
              visit={loaded.visit}
              visits={loaded.view.visits}
              step={step}
              filesRemoved={loaded.view.filesRemoved}
              logs={shown.logs}
              document={shown.document}
              role={loaded.view.descriptor.agent}
              commands={loaded.commands}
              now={now}
              restarted={loaded.facts.restartWait}
              planRevision={planRevision}
            />
          </LoadEarlier>
        </>
      ) : null}
    </TabBody>
  );
}

/** The Output tab: nothing for a run with no chosen step. */
export function OutputTab(props: {
  flow: FlowView;
  scope: StepScope | null;
  now: number;
  onCount: (count: number | null) => void;
}): ReactElement | null {
  const { scope, ...rest } = props;
  return scope ? <StepOutput scope={scope} {...rest} /> : null;
}
