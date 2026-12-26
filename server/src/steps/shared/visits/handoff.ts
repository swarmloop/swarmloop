import { createHash } from 'node:crypto';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import type { DocumentDraft } from '../../../history/visits/visit';
import { countsFor, type GateStamp } from '../../../history/visits/gate-stamp';
import { STORED_REVIEWERS } from '../../../contract/steps/steps';
import type { Subtask } from '../../../contract/steps/subtask';
import { reviewKinds, storedReview, storedReviewers } from '../../../agent-result/stored-review';
import { legacyHandoff, type HandoffEntry } from '../../../agent-result/legacy/handoff';
import { ARTIFACTS, REVIEWS } from '../../contract/artifacts';
import type { FailedCommand } from '../../../environment/project/types';
import type { Issue } from '../../contract/step-contract';
import { isPipelineReturn } from '../../follow-up';
import { stampGate } from './gate';
import { withoutStartedAttempts } from '../../pipeline/report/report';

export function textDocument(kind: string, body: string): DocumentDraft {
  return { kind, fileName: '', body };
}

/** The source of a CI problem that is not in the code. It is never sent back to an agent. */
export const CI_INFRA_SOURCE = 'ci-infra';

/** A problem sent back to a step. The same body from the same source always has the same id. */
export function issueOf(source: string, title: string, body: string, failed: FailedCommand[] = []): Issue {
  const digest = createHash('sha1').update(`${source}\n${body}`).digest('hex').slice(0, 10);
  return { id: `${source}-${digest}`, source, title, body, ...(failed.length > 0 ? { failed } : {}) };
}

export function returnNotes(parts: Pick<Issue, 'source' | 'body'>[]): DocumentDraft {
  return textDocument(
    ARTIFACTS.return.kind,
    `${parts.map((part) => `## ${part.source}\n${part.body.trimEnd()}`).join('\n\n')}\n`,
  );
}

/** The return notes of the issues a step sends back: the ones that are in the code. Null when none is left. */
function issueReturnNotes(issues: Issue[]): DocumentDraft | null {
  const sent = issues.filter((issue) => issue.source !== CI_INFRA_SOURCE);
  return sent.length > 0 ? returnNotes(sent) : null;
}

/** The documents of a step that returns to implement, with the notes of its issues unless it brings its own. */
export function returnDocuments(documents: DocumentDraft[], issues: Issue[]): DocumentDraft[] {
  if (documents.some((document) => document.kind === ARTIFACTS.return.kind)) {
    return documents;
  }
  const notes = issueReturnNotes(issues);
  return notes ? [...documents, notes] : documents;
}

function isEntry(item: unknown): item is HandoffEntry {
  const { step, body } = (item ?? {}) as Partial<Record<keyof HandoffEntry, unknown>>;
  return typeof step === 'string' && typeof body === 'string';
}

/** The stored handoff: JSON `[{step, body}]`, or the `## <step>` text of a run from before. */
function readHandoff(stored: string | null): HandoffEntry[] {
  if (!stored?.trim()) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(stored);
    if (Array.isArray(parsed) && parsed.every(isEntry)) {
      return parsed;
    }
  } catch {
    // not JSON: a handoff written before
  }
  return legacyHandoff(stored);
}

/** The handoff as the `## <step>` blocks a prompt and the dashboard show. Empty when there is none. */
export function handoffText(stored: string | null): string {
  const entries = readHandoff(stored);
  return entries.map((item) => `## ${item.step}\n${item.body}\n`).join('\n');
}

export function mergeHandoff(previous: string | null, step: string, body: string): string {
  const entries = readHandoff(previous);
  const next = { step, body: body.trim() };
  const index = entries.findIndex((item) => item.step === step);
  if (index >= 0) {
    entries[index] = next;
  } else {
    entries.push(next);
  }
  return JSON.stringify(entries);
}

export function withHandoff(
  sections: { heading: string; body: string }[],
  handoff: string | null,
): { heading: string; body: string }[] {
  const text = handoffText(handoff);
  return text.trim() ? [...sections, { heading: 'What previous steps did', body: text }] : sections;
}

/** The open questions of a subtask, as the assumptions it records in its summary. */
export function assumptions(questions: string): string {
  return questions
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => `- assumed: ${line.replace(/^-\s*/, '')}`)
    .join('\n');
}

/** The `Contract` section a subtask's prompt carries: the decisions its parent holds right now. */
export function withContract(
  sections: { heading: string; body: string }[],
  contract: string | null,
): { heading: string; body: string }[] {
  return contract?.trim() ? [...sections, { heading: 'Contract', body: contract }] : sections;
}

/** The `Subtasks` section: per task its title, what it changed and its files. Left out when the run has no tasks. */
export function withSubtasks(
  sections: { heading: string; body: string }[],
  tasks: Subtask[] | null,
  lead?: string,
): { heading: string; body: string }[] {
  if (!tasks?.length) {
    return sections;
  }
  const entries = tasks.map((task) =>
    [
      `- ${task.title}`,
      `  changed: ${[task.description, task.note].filter((part) => part?.trim()).join(' ')}`,
      `  files: ${task.files.join(', ')}`,
    ].join('\n'),
  );
  return [...sections, { heading: 'Subtasks', body: [lead, ...entries].filter(Boolean).join('\n') }];
}

/**
 * The contract with a decision added under `decisions:`. The heading is created when the contract has none. `at` is an
 * ISO time written after the task id; it is left out when none is given.
 */
export function withDecision(contract: string, taskId: string, answer: string, at?: string): string {
  const [first = '', ...rest] = answer.trim().split('\n');
  const entry = [`- subtask ${taskId}${at ? ` at ${at}` : ''}: ${first}`, ...rest.map((line) => `  ${line}`)].join(
    '\n',
  );
  const body = contract.trimEnd();
  return `${body}${/^decisions:\s*$/m.test(body) ? '\n' : `${body ? '\n\n' : ''}decisions:\n`}${entry}\n`;
}

/** Adds a `heading:` section with its text to the end of a resumed session's prompt; left out when the text is empty. */
function appendSection(prompt: string, heading: string, text: string | null): string {
  return text?.trim() ? `${prompt}\n\n${heading}:\n${text.trimEnd()}` : prompt;
}

/** A `{ heading, body }` section added to a step's prompt sections; left out when the text is empty. */
function withSection(
  sections: { heading: string; body: string }[],
  heading: string,
  text: string | null,
): { heading: string; body: string }[] {
  return text?.trim() ? [...sections, { heading, body: text }] : sections;
}

/** A resumed session's prompt with the `Impact` section added at its end. */
export function appendImpact(prompt: string, impact: string | null): string {
  return appendSection(prompt, 'Impact', impact);
}

/** The `Impact` section a step's prompt carries. Left out when the list is empty. */
export function withImpact(
  sections: { heading: string; body: string }[],
  impact: string | null,
): { heading: string; body: string }[] {
  return withSection(sections, 'Impact', impact);
}

/** A resumed session's prompt with the `Mechanisms` section added at its end. */
export function appendMechanisms(prompt: string, mechanisms: string | null): string {
  return appendSection(prompt, 'Mechanisms', mechanisms);
}

/** The `Mechanisms` section a step's prompt carries. Left out when the list is empty. */
export function withMechanisms(
  sections: { heading: string; body: string }[],
  mechanisms: string | null,
): { heading: string; body: string }[] {
  return withSection(sections, 'Mechanisms', mechanisms);
}

export async function recordHandoff(
  documents: DocumentRepository,
  key: string,
  step: string,
  body: string,
): Promise<DocumentDraft> {
  return textDocument(
    ARTIFACTS.handoff.kind,
    mergeHandoff(await documents.latestBody(key, ARTIFACTS.handoff.kind), step, body),
  );
}

export function handoffSection(text: string | null, step: string): string {
  return (
    readHandoff(text)
      .find((item) => item.step === step)
      ?.body.trim() ?? ''
  );
}

/** The document kinds a run's return notes are made of. */
export function returnKinds(): string[] {
  const kinds = new Set([ARTIFACTS.return.kind, ARTIFACTS.issues.kind, ARTIFACTS.pipelineLog.kind]);
  for (const source of STORED_REVIEWERS) {
    for (const kind of reviewKinds(source)) kinds.add(kind);
  }
  return [...kinds];
}

/** The return notes: the stored ones, else the latest issues, else the ones the latest reviews and pipeline result call for. */
export function composedReturn(stored: { id?: number; kind: string; body: string }[]): string | null {
  const kinds = new Set(returnKinds());
  const documents = stored.filter((item) => kinds.has(item.kind));
  const latest = (kind: string): string | null =>
    [...documents].reverse().find((item) => item.kind === kind)?.body ?? null;
  const returned = latest(ARTIFACTS.return.kind);
  if (returned?.trim()) {
    return returned;
  }
  const issued = issueReturnNotes(ARTIFACTS.issues.parse(latest(ARTIFACTS.issues.kind) ?? '[]'));
  if (issued) {
    return issued.body;
  }
  const parts: { source: string; body: string }[] = [];
  for (const source of storedReviewers(documents)) {
    const body = latest(REVIEWS.of(source));
    if (body && storedReview(source, documents)?.decision === 'return') {
      parts.push({ source, body });
    }
  }
  const pipeline = latest(ARTIFACTS.pipelineLog.kind);
  if (pipeline && hasLine(pipeline, 'result: fail')) {
    parts.push({ source: 'pipeline', body: pipeline });
  }
  return parts.length > 0 ? returnNotes(parts).body : null;
}

/** The return notes of the run: the stored ones, or the ones its latest reviews and pipeline result call for. */
export async function returnedNotes(documents: DocumentRepository, runId: number): Promise<string | null> {
  return composedReturn(await documents.listDocuments(runId));
}

/** The document read the latest return notes of a run take. */
export type ReturnedNotesReads = Pick<DocumentRepository, 'latestDocuments'>;

/**
 * The same notes as `returnedNotes`, read from the newest document of each of `returnKinds()`, so a caller that asks
 * often does not load every stored version of the run.
 */
export async function latestReturnedNotes(documents: ReturnedNotesReads, runId: number): Promise<string | null> {
  return composedReturn(await documents.latestDocuments([runId], returnKinds()));
}

/** The document read the newest return id of a run takes. */
export type NewestReturnReads = Pick<DocumentRepository, 'latestIds'>;

/** The id of the newest return the run holds: the code review's return notes, or the issues of a failed check or pipeline. */
export async function newestReturn(documents: NewestReturnReads, runId: number): Promise<number> {
  const kinds = [ARTIFACTS.return.kind, ARTIFACTS.issues.kind];
  return Math.max(0, ...(await documents.latestIds(runId, kinds)).values());
}

/** True when the notes are a return of the reviewers or the checks, not a failed pipeline. */
export function reviewReturn(returned: string | null): boolean {
  return Boolean(returned?.trim()) && !isPipelineReturn(returned);
}

/** What an unfixed mark was recorded for: the commits the failed pipeline ran on, not the re-runs asked for them. */
function unfixedFingerprint(pipelineRef: string | null): string {
  return withoutStartedAttempts(pipelineRef ?? '').trim();
}

/** Records the issues a pipeline return left unchanged, as a gate for this generation and the commits CI judged. */
export async function recordUnfixed(
  documents: DocumentRepository,
  run: RunEntity,
  issues: Issue[],
  pipelineRef: string | null,
): Promise<void> {
  if (issues.length === 0) {
    return;
  }
  await documents.putDocument(run, ARTIFACTS.unfixedIssue.kind, issues.map((issue) => issue.id).join('\n'));
  await stampGate(documents, run, ARTIFACTS.unfixedIssue.kind, unfixedFingerprint(pipelineRef));
}

/**
 * The pipeline issues sent back to implement, and the ids of those it already answered without a change. A mark counts
 * only for the generation and the commits it was recorded for; after a Rebase or a Replay it does not.
 */
export async function pipelineAnswers(
  documents: DocumentRepository,
  run: Pick<RunEntity, 'id' | 'generation'>,
): Promise<{ issues: Issue[]; unfixed: Set<string> }> {
  const stored = await documents.listDocuments(run.id);
  const newest = (kind: string): { body: string; stamp: string | null } | undefined =>
    [...stored].reverse().find((item) => item.kind === kind);
  const mark = newest(ARTIFACTS.unfixedIssue.kind);
  const fingerprint = unfixedFingerprint(newest(ARTIFACTS.pipelineRef.kind)?.body ?? null);
  const counts = mark?.stamp ? countsFor(run, JSON.parse(mark.stamp) as GateStamp, fingerprint) : false;
  return {
    issues: ARTIFACTS.issues
      .parse(newest(ARTIFACTS.issues.kind)?.body || '[]')
      .filter((issue) => issue.source === 'pipeline'),
    unfixed: new Set(counts ? mark?.body.split('\n') : []),
  };
}

function hasLine(body: string, line: string): boolean {
  return body.split(/\r?\n/).some((item) => item.trim() === line);
}
