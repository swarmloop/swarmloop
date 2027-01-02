import type { DocumentEntity, RunEntity } from '../../../history/entities';
import type { FlowItem } from '../../../contract/api';
import { issueKeyOf } from '../../../integrations/issue-tracker/issue-tracker.registry';
import { answered, openQuestions } from './answers';
import { askerOf, readStoredQuestions } from './question-parts';
import { withoutSkipped } from '../subtasks/subtask-question-line';
import { parseSubtasks, SUBTASKS_KIND, isEpic } from '../../../contract/steps/subtask';
import { research } from '../../../agent-result/definitions/plan/research';
import { storedResult } from '../../../agent-result/stored-result';
import type { ResearchResult } from '../../../agent-result/definitions/plan/research';
import { plan, type PlanResult } from '../../../agent-result/definitions/plan/plan';
import { QUESTION_RECORD_KIND } from '../../../history/runs/run-open-items';
import { latest } from '../../../history/documents/latest-document';

/** The open questions of one kind of document, each with the answer the person already gave. */
function questionItems(
  documents: DocumentEntity[],
  kind: string,
  results: Parameters<typeof openQuestions>[1],
  /** The step whose document the questions were read from; it asks a question that has no stored parts. */
  asker: string,
  /** Only the questions the server stored parts for: the others are old questions of an earlier step. */
  withParts = false,
): FlowItem[] {
  const stored = answered(latest(documents, 'answers') ?? '');
  const parts = readStoredQuestions(latest(documents, 'question_parts') ?? '');
  const askedAt = [...documents].reverse().find((document) => document.kind === kind)?.createdAt ?? '';
  return openQuestions(latest(documents, kind) ?? '', results).flatMap((question) => {
    const found = parts.find((item) => item.question === question);
    if (withParts && !found) return [];
    // Parts of a question without stored ones exist in the item only, never stored.
    const shown = found?.parts ?? { decide: question, sides: [], full: '', askedAt, asker };
    return {
      kind: 'question',
      id: question,
      label: question,
      answer: stored.get(question) ?? '',
      parts: shown,
    };
  });
}

function pasteItems(documents: DocumentEntity[], pasteUrls: string[]): FlowItem[] {
  const pending = pendingUrl(latest(documents, 'pending'));
  return pending && !pasteUrls.includes(pending) && !issueKeyOf(pending)
    ? [{ kind: 'paste', id: pending, label: pending, answer: '' }]
    : [];
}

/** The kinds of document `openItems` reads: its latest of each is all it needs. */
export const OPEN_ITEM_KINDS = [
  'questions',
  'answers',
  'question_parts',
  'subtask_questions',
  SUBTASKS_KIND,
  'review_questions',
  'pending',
  'passed_on',
  QUESTION_RECORD_KIND,
  research.kind,
  plan.kind,
];

export function openItems(
  run: Pick<RunEntity, 'key' | 'taskId' | 'currentStep' | 'parentRunId' | 'epicAt'>,
  documents: DocumentEntity[],
  pasteUrls: string[],
): FlowItem[] {
  const itemsOut: FlowItem[] = [];
  const asker = askerOf(run, run.currentStep);
  if (run.currentStep === 'research' || run.currentStep === 'plan') {
    itemsOut.push(
      ...questionItems(
        documents,
        'questions',
        [storedResult<ResearchResult>(research, documents), storedResult<PlanResult>(plan, documents)],
        asker,
      ),
    );
  } else {
    // A question the planner escalated to the person who started the run waits in the questions at the step the run is at.
    itemsOut.push(...questionItems(documents, 'questions', [], asker, true));
  }
  if (isEpic(run)) {
    // A question of a skipped task is asked of no one.
    const items = questionItems(documents, 'subtask_questions', [], asker);
    const asked = new Set(
      withoutSkipped(
        items.map((item) => item.id),
        parseSubtasks(latest(documents, SUBTASKS_KIND) ?? ''),
      ),
    );
    itemsOut.push(...items.filter((item) => asked.has(item.id)));
  }
  if (run.currentStep === 'code-review') {
    itemsOut.push(...questionItems(documents, 'review_questions', [], asker));
  }
  if (run.currentStep === 'requirements') {
    itemsOut.push(...pasteItems(documents, pasteUrls));
  }
  return itemsOut;
}

/**
 * The answered questions of a run, when the person answered every question the run holds open; null while one has no
 * answer or none is answered. A start after such answers has an input the step has not read yet.
 */
export function answeredQuestions(
  run: Pick<RunEntity, 'key' | 'taskId' | 'currentStep' | 'parentRunId' | 'epicAt'>,
  documents: DocumentEntity[],
): FlowItem[] | null {
  const questions = openItems(run, documents, []).filter((item) => item.kind === 'question');
  const answered = questions.filter((item) => item.answer.trim() !== '');
  return answered.length > 0 && answered.length === questions.length ? answered : null;
}

function pendingUrl(body: string | null): string | null {
  if (!body?.trim()) {
    return null;
  }
  try {
    const parsed = JSON.parse(body) as { url?: unknown };
    return typeof parsed.url === 'string' && parsed.url ? parsed.url : null;
  } catch {
    return null;
  }
}
