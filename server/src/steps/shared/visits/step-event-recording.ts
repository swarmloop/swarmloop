import { Logger } from '@nestjs/common';
import type { StepName } from '../../../contract/steps/steps';
import { requirementsView } from '../../../contract/documents/requirements-view';
import { withoutTimestamp } from '../../../contract/reasons/event-text';
import { isStopNote } from '../../../contract/states/run-state';
import type { AttemptFacts, StepEventDraft } from '../../../contract/steps/step-events';
import { redact } from '../../../config/env/redact';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { StepEventLog } from '../../../history/documents/step-event.log';
import type { DocumentDraft } from '../../../history/visits/visit';
import { firstLine } from '../../contract/artifact';
import { ARTIFACTS, LOG_KIND, REVIEWS, artifactOf } from '../../contract/artifacts';
import { summarizePlan, summarizeReview } from '../../contract/artifact-summaries';
import type { InputSpec, Issue } from '../../contract/step-contract';
import { recordStepEvent, recordStepEvents } from '../../../core/output/step-event-scope';

/** The steps whose pass closes the issues they opened. */
const RESOLVING_STEPS: StepName[] = ['code-review', 'pipeline'];

/** One line that tells what a stored document holds. A step that revises the plan is named by its checklist. */
function documentSummary(kind: string, body: string, step: StepName): string {
  if (REVIEWS.matches(kind)) {
    return summarizeReview(body);
  }
  if (kind === ARTIFACTS.requirements.kind && (step === 'plan' || step === 'plan-improve')) {
    const plan = summarizePlan(body);
    if (plan) {
      return plan;
    }
  }
  const entry = artifactOf(kind);
  try {
    return entry ? entry.summarize(entry.parse(body)) : firstLine(body);
  } catch {
    return firstLine(body);
  }
}

async function storeLogged(
  log: StepEventLog,
  events: StepEventDraft[],
  outputs: { index: number; text: string }[],
  extra?: object,
): Promise<void> {
  try {
    await log.append(events, outputs);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    new Logger('StepEvents').error(`${events[0].kind} of ${events[0].step} was not recorded: ${redact(text, extra)}`);
  }
}

/** Stores an event of a step. A failed write is logged and never thrown, so it cannot fail the step. */
export function stepEventSink(
  log: StepEventLog,
  extra?: object,
): (event: StepEventDraft, output?: string) => Promise<void> {
  return (event, output) => storeLogged(log, [event], output === undefined ? [] : [{ index: 0, text: output }], extra);
}

/** Stores the events of a step that were recorded together with one write. A failed write is logged and never thrown. */
export function stepEventsSink(log: StepEventLog, extra?: object): (events: StepEventDraft[]) => Promise<void> {
  return (events) => storeLogged(log, events, [], extra);
}

/** One `input.received` for each input the step read, with the document it got. A step that reads issues also records the handoff it took, once. */
export async function recordInputs(
  documents: DocumentRepository,
  log: StepEventLog,
  runId: number,
  step: StepName,
  spec: InputSpec,
  input: Record<string, unknown>,
  latestIssues: () => Promise<Issue[] | null>,
): Promise<void> {
  const read = Object.entries(spec).filter(([, entry]) => !entry.late);
  const ids = await documents.latestIds(
    runId,
    read.map(([, entry]) => entry.artifact.kind),
  );
  recordStepEvents(
    read.map(([name, entry]) => {
      const kind = entry.artifact.kind;
      const value = input[name];
      const present = value !== null && value !== undefined;
      const view =
        present && kind === ARTIFACTS.requirements.kind
          ? requirementsView(typeof value === 'string' ? value : '')
          : null;
      return {
        kind: 'input.received' as const,
        name,
        inputKind: kind,
        documentId: ids.get(kind) ?? 'absent',
        summary: present ? entry.artifact.summarize(value) : 'absent',
        ...(view ? { meta: [view.meta, view.approval].filter(Boolean).join(' · ') } : {}),
      };
    }),
  );
  if (Object.values(spec).some((entry) => entry.artifact.kind === ARTIFACTS.issues.kind)) {
    await recordHandoffReceived(documents, log, runId, step, latestIssues);
  }
}

async function recordHandoffReceived(
  documents: DocumentRepository,
  log: StepEventLog,
  runId: number,
  step: StepName,
  latestIssues: () => Promise<Issue[] | null>,
): Promise<void> {
  const handoffId = (await documents.latestIds(runId, [ARTIFACTS.handoff.kind])).get(ARTIFACTS.handoff.kind);
  if (handoffId === undefined || (await log.hasReceived(runId, step, handoffId))) {
    return;
  }
  const issues = (await latestIssues()) ?? [];
  const issueIds = issues.map((issue) => issue.id);
  if (issueIds.length > 0) {
    const from = [...new Set(issues.map((issue) => issue.source))].join(', ');
    recordStepEvent({ kind: 'handoff.received', handoffId, issueIds, from });
  }
}

interface StepEndFacts {
  runId: number;
  step: StepName;
  attemptId: string;
  outcome: string;
  moveTo?: StepName;
  line: string;
  issues: Issue[];
  /** The documents the visit stored. */
  stored: DocumentDraft[];
  /** The step the run goes to when this attempt ended well. Null when it stays. */
  target: StepName | null;
  facts?: AttemptFacts;
}

/** What a closed visit produced and sent on, ending with `attempt.finished`. */
export async function recordEnd(documents: DocumentRepository, log: StepEventLog, end: StepEndFacts): Promise<void> {
  if (RESOLVING_STEPS.includes(end.step) && end.outcome === 'ok' && end.moveTo === undefined) {
    const now = new Set(end.issues.map((issue) => issue.id));
    for (const issueId of (await log.openIssues(end.runId, end.step)).filter((id) => !now.has(id))) {
      recordStepEvent({ kind: 'issue.resolved', issueId, evidence: `${end.step} ${end.attemptId}` });
    }
  }
  for (const issue of end.issues) {
    recordStepEvent({
      kind: 'issue.opened',
      issueId: issue.id,
      source: issue.source,
      title: issue.title,
      line: firstLine(issue.body),
      returnedTo: end.moveTo ?? null,
    });
  }
  const ids = await documents.latestIds(
    end.runId,
    end.stored.map((document) => document.kind),
  );
  const handoffKind = ARTIFACTS.handoff.kind;
  // The handoff has its own event, and the agent log is not an artifact a person reads.
  const artifacts = end.stored.filter((document) => document.kind !== handoffKind && document.kind !== LOG_KIND);
  const artifactKinds = artifacts.map((document) => document.kind);
  const summaries = artifacts.map((document) => documentSummary(document.kind, document.body, end.step));
  artifacts.forEach((document, index) => {
    recordStepEvent({
      kind: 'artifact.produced',
      artifactKind: document.kind,
      documentId: ids.get(document.kind) ?? 0,
      summary: summaries[index],
    });
  });
  const handoffId = ids.get(handoffKind);
  if (handoffId !== undefined && end.stored.some((document) => document.kind === handoffKind)) {
    recordStepEvent({
      kind: 'handoff.sent',
      handoffId,
      targetStep: end.target,
      artifactKinds,
      issueIds: end.issues.map((issue) => issue.id),
      summaries,
    });
  }
  if (isStopNote(end.line)) {
    recordStepEvent({ kind: 'attempt.interrupted', route: 'stopped', summary: withoutTimestamp(end.line) });
    return;
  }
  recordStepEvent({
    kind: 'attempt.finished',
    route: end.moveTo ?? end.outcome,
    summary: withoutTimestamp(end.line),
    ...(end.facts ? { facts: end.facts } : {}),
  });
}
