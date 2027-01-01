import { useMemo } from 'react';
import type { StepView } from '@contract/api';
import type { LogMessage } from '@contract/readable-log/readable-log';
import type { StepEvent } from '@contract/steps/step-events';
import { issueLinks, problemSummary, type IssueLinks } from '../../transcript/model/model';
import { useStepEvents } from '../../transcript/use-step-events';
import { WAITED, shownStatus, stepText, visitChecks, windowLabel } from '../../status/step-view';

type Visit = StepView['visits'][number];

interface StepEvidence {
  events: StepEvent[] | null;
  eventsError: string | null;
  retryEvents: () => void;
  problems: { firstId: string | null; count: number } | null;
  issues: IssueLinks;
}

/** The events of the step, and the events of the whole run when the step took a handoff: problems and issue links come from them. */
export function useStepEvidence(runKey: string, step: string, view: StepView | null): StepEvidence {
  const { events, error: eventsError, retry: retryEvents } = useStepEvents(runKey, step, view?.eventsCursor ?? null);
  // The source of a returned issue is another step, so its events are read only when this step took a handoff.
  const received = events?.some((event) => event.kind === 'handoff.received') ?? false;
  const run = useStepEvents(runKey, null, received ? (view?.eventsCursor ?? null) : null);
  const problems = useMemo(() => (events ? problemSummary(events) : null), [events]);
  const issues = useMemo(() => issueLinks(run.events ?? []), [run.events]);
  return { events, eventsError, retryEvents, problems, issues };
}

interface DocumentsOf {
  shownChecks: StepView['checks'];
  logs: LogMessage[];
  document: string;
}

/** What the documents part shows for the visit and the selected check. A step that recorded events shows its errors and returns in the transcript, not as documents. */
export function documentsOf({
  step,
  view,
  visit,
  latest,
  check,
  recorded,
  storedMessages,
}: {
  step: string;
  view: StepView;
  visit: Visit | undefined;
  latest: boolean;
  check: string | null;
  recorded: boolean;
  storedMessages: LogMessage[] | null;
}): DocumentsOf {
  const checks = visitChecks(visit);
  const shownChecks = checks.length > 0 ? checks : view.checks;
  const selected = shownChecks.find((item) => item.name === check);
  const shownVisit =
    recorded && visit
      ? { ...visit, documents: visit.documents.filter((item) => item.kind !== 'error' && item.kind !== 'return') }
      : visit;
  const text = stepText(step, shownVisit, selected, checks, latest ? view.report : undefined);
  return {
    shownChecks,
    logs: selected ? [] : text.logs.length > 0 ? text.logs : (storedMessages ?? []),
    document: text.document,
  };
}

interface VisitFacts {
  latest: boolean;
  label: string;
  /** The chosen visit itself waited and is finished, whatever word the step's window shows. */
  waited: boolean;
  shownDuration: number;
  shownAttempt: number;
}

/** Where the shown visit stands: whether it is the latest, the word of its window, and the time and number the header shows. */
export function visitFacts({
  view,
  visit,
  attempt,
  boardStatus,
  runStatus,
  now,
  revision,
}: {
  view: StepView;
  visit: Visit | undefined;
  attempt: number;
  boardStatus?: string;
  runStatus?: string;
  now: number;
  revision: string;
}): VisitFacts {
  const latest = attempt === view.visits.length - 1;
  return {
    latest,
    label: windowLabel(boardStatus, visit, latest, runStatus),
    waited: visit !== undefined && shownStatus(visit.status, latest, runStatus, visit.killReason) === WAITED,
    // A running visit is counted up to now.
    shownDuration: visit?.status === 'running' ? Math.max(0, now - Date.parse(revision)) : (visit?.durationMs ?? 0),
    shownAttempt: visit?.attempt ?? 0,
  };
}
