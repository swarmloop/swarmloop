'use client';

import Paper from '@mui/material/Paper';
import type { PlanRevision } from '@contract/backlog/plan-chat';
import { runPath, runViewOf } from '../../../../lib/view-paths';
import { useViewUrl } from '../../../../lib/view-url';
import { useStep } from '../../use-step';
import type { CheckCommandView } from '@contract/api';
import { commandSummary, liveCommands as withLive, visitCommands } from '../../check-commands';
import { useVisitLog } from '../../history/use-visit-log';
import { StepImages } from './images/step-images';
import { StepDocuments } from './step-documents';
import { StepHeader } from './step-header';
import { StepNotice } from './step-notice';
import { EventsError, LoadEarlier, StepLoadError, StepLoading } from './parts';
import { documentsOf, slowestPreparedOf, useStepEvidence, visitFacts } from './data';

export function StepDetail({
  runKey,
  step,
  live,
  revision,
  visitMark,
  now,
  onReplay,
  runStatus,
  onResume,
  resumeLabel,
  resumeTip,
  attempts,
  liveCommands,
  restartedAt,
  planRevision,
  returnWords,
  boardStatus,
}: {
  runKey: string;
  step: string;
  live: boolean;
  revision: string;
  /** Moves when a visit of the step starts or ends. */
  visitMark: string;
  now: number;
  onReplay?: () => void;
  runStatus?: string;
  onResume?: () => void;
  resumeLabel?: string;
  resumeTip?: string;
  attempts: number;
  /** The rows of the latest checks attempt from the live flow: they replace the step view's rows of that attempt. */
  liveCommands?: CheckCommandView[];
  /** When the server restarted while this step's agent kept running; set only during that wait. */
  restartedAt?: string;
  /** For the plan step: the latest plan change, marked in the plan checklist. */
  planRevision?: PlanRevision | null;
  /** Why this step sent work back, in words from the server. */
  returnWords?: string;
  /** The status of this step's chip on the board: `idle` over old visits means a relaunch will run it again. */
  boardStatus?: string;
}): React.ReactElement | null {
  const { pathname, go } = useViewUrl();
  const pathView = runViewOf(pathname);
  const pinned = pathView.step === step;
  const check = pinned ? pathView.check : null;
  const { view, attempt, error, loading, retry } = useStep(
    runKey,
    step,
    live,
    visitMark,
    attempts,
    pinned ? pathView.attempt : null,
  );
  const stored = useVisitLog(runKey, step, view?.visits[attempt]);
  const { events, eventsError, run, waited, problems, issues } = useStepEvidence(runKey, step, view, attempt);

  if (error) {
    return <StepLoadError error={error} retry={retry} />;
  }
  if (loading || !view) {
    return <StepLoading />;
  }
  const visit = view.visits[attempt];
  const { latest, restartWait, label, shownDuration, shownAttempt } = visitFacts({
    view,
    visit,
    attempt,
    restartedAt,
    boardStatus,
    runStatus,
    step,
    now,
    revision,
  });
  const { shownChecks, logs, document } = documentsOf({
    step,
    view,
    visit,
    latest,
    check,
    recorded: events !== null && events.length > 0,
    storedText: stored.text,
  });
  const commands = view.commands ? visitCommands(withLive(view.commands, liveCommands), visit) : undefined;
  return (
    <Paper sx={{ mt: 3, p: 2.5, border: 1, borderColor: 'divider', minWidth: 0 }}>
      <StepHeader
        step={step}
        runStatus={runStatus}
        onReplay={onReplay}
        onResume={onResume}
        resumeLabel={resumeLabel}
        resumeTip={resumeTip}
        view={view}
        attempt={attempt}
        runKey={runKey}
        attempts={attempts}
        visit={visit}
        label={label}
        shownDuration={shownDuration}
        shownAttempt={shownAttempt}
        problemId={problems?.firstId ?? null}
        problemCount={problems?.count ?? 0}
        commands={commands ? commandSummary(commands, now) : undefined}
        preparing={live && !visit}
        slowestPrepared={slowestPreparedOf(waited, visit, run.events)}
      />
      <StepNotice
        returnWords={returnWords}
        restartedAt={restartWait ? restartedAt : undefined}
        interruption={visit?.interruption}
      />
      <StepImages runKey={runKey} step={step} revision={revision} />
      {eventsError ? <EventsError text={eventsError} /> : null}
      <LoadEarlier onTop={stored.loadEarlier}>
        <StepDocuments
          runKey={runKey}
          revision={revision}
          events={eventsError ? [] : events}
          issues={issues}
          shownChecks={shownChecks}
          check={check}
          setCheck={(name) =>
            go({ path: runPath(runKey, { step, attempt: visit?.attempt ?? shownAttempt, check: name }) })
          }
          visit={visit}
          visits={view.visits}
          step={step}
          filesRemoved={view.filesRemoved}
          logs={logs}
          document={document}
          role={view.descriptor.agent}
          commands={commands}
          now={now}
          restarted={restartWait}
          planRevision={planRevision}
        />
      </LoadEarlier>
    </Paper>
  );
}
