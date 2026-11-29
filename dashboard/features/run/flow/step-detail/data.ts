import { useMemo } from 'react';
import type { StepView } from '@contract/api';
import type { StepEvent } from '@contract/steps/step-events';
import { slowestBeforeAttempt } from '../../transcript/model/prepared-wait';
import { issueLinks, problemSummary, type IssueLinks } from '../../transcript/model/model';
import { useStepEvents } from '../../transcript/use-step-events';
import { stepText, visitChecks, windowLabel } from '../../status/step-view';

type Visit = StepView['visits'][number];

/** A wait before a visit is read from the events of the whole run from this long on. */
const WAITED_MS = 30_000;

interface StepEvidence {
  events: StepEvent[] | null;
  eventsError: string | null;
  run: { events: StepEvent[] | null };
  waited: boolean;
  problems: { firstId: string | null; count: number } | null;
  issues: IssueLinks;
}

/** The events of the step, and the events of the whole run when the step needs them: problems and issue links come from them. */
export function useStepEvidence(runKey: string, step: string, view: StepView | null, attempt: number): StepEvidence {
  const running = view?.visits[attempt]?.status === 'running';
  const { events, error: eventsError } = useStepEvents(runKey, step, view?.eventsCursor ?? null, running);
  // The source of a returned issue is another step, so its events are read only when this step took a handoff.
  const received = events?.some((event) => event.kind === 'handoff.received') ?? false;
  const waited = (view?.visits[attempt]?.preparedMs ?? 0) > WAITED_MS;
  const run = useStepEvents(runKey, null, received || waited ? (view?.eventsCursor ?? null) : null, running);
  const problems = useMemo(() => (events ? problemSummary(events) : null), [events]);
  const issues = useMemo(() => issueLinks(run.events ?? []), [run.events]);
  return { events, eventsError, run, waited, problems, issues };
}

/** The slowest server command before the visit, when the wait before it was long enough to be read. */
export function slowestPreparedOf(
  waited: boolean,
  visit: Visit | undefined,
  runEvents: StepEvent[] | null,
): { command: string; ms: number } | null {
  return waited && visit?.attemptId && runEvents
    ? slowestBeforeAttempt(runEvents, visit.attemptId, visit.preparedMs ?? 0)
    : null;
}

interface DocumentsOf {
  shownChecks: StepView['checks'];
  logs: string;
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
  storedText,
}: {
  step: string;
  view: StepView;
  visit: Visit | undefined;
  latest: boolean;
  check: string | null;
  recorded: boolean;
  storedText: string | null;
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
    logs: selected ? '' : text.logs || (storedText ?? ''),
    document: text.document,
  };
}

interface VisitFacts {
  latest: boolean;
  restartWait: boolean;
  label: string;
  shownDuration: number;
  shownAttempt: number;
}

/** Where the shown visit stands: whether it is the latest, the word of its window, and the time and number the header shows. */
export function visitFacts({
  view,
  visit,
  attempt,
  restartedAt,
  boardStatus,
  runStatus,
  step,
  now,
  revision,
}: {
  view: StepView;
  visit: Visit | undefined;
  attempt: number;
  restartedAt?: string;
  boardStatus?: string;
  runStatus?: string;
  step: string;
  now: number;
  revision: string;
}): VisitFacts {
  const latest = attempt === view.visits.length - 1;
  const restartWait = Boolean(restartedAt) && latest && visit?.status === 'running';
  return {
    latest,
    restartWait,
    label: windowLabel(restartWait, boardStatus, visit, latest, runStatus, step),
    // A running visit is counted up to now.
    shownDuration: visit?.status === 'running' ? Math.max(0, now - Date.parse(revision)) : (visit?.durationMs ?? 0),
    shownAttempt: visit?.attempt ?? 0,
  };
}
