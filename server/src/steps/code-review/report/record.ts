import { isChecked } from '../../../agent-result/definitions/review';
import type { ReviewResult } from '../../../agent-result/definitions/review';
import type { ReviewReportResult } from '../../../agent-result/definitions/review-report';
import type { DocumentDraft } from '../../../history/visits/visit';
import { ARTIFACTS, REVIEWS, reviewResultOf } from '../../contract/artifacts';
import { textDocument } from '../../shared/visits/handoff';
import { assumedLine } from '../../implement/asking/question';

/** What one reviewer decided: its stored result, and the document text a person and the next prompts read. */
export interface Opinion {
  kind: string;
  decision: 'ok' | 'return';
  body: string;
  result: ReviewResult;
}

/** One `<id> <status>: <note>` line for each requirement mark, in id order. */
function markLines(result: ReviewResult): string {
  const number = (id: string): number => Number(id.replace(/\D/g, ''));
  const marks = [...(result.requirements ?? [])].sort(
    (a, b) => number(a.id) - number(b.id) || a.id.localeCompare(b.id),
  );
  return marks.map((mark) => `${mark.id} ${mark.status}: ${mark.note}\n`).join('');
}

/** One `<section>: <findings>` line for each section that found something, so implement and the report read it. */
function sectionLines(result: ReviewResult): string {
  return Object.entries(result.sections ?? {})
    .filter(([, findings]) => !isChecked(findings))
    .map(([section, findings]) => `${section}: ${findings.trim()}\n`)
    .join('');
}

/** The `review_<name>` document: the review, the findings of its sections, the requirement marks, then the decision line. */
export function renderReview(result: ReviewResult): string {
  const reason = result.reason ? `reason: ${result.reason}\n` : '';
  return `${result.review.trimEnd()}\n${sectionLines(result)}${markLines(result)}decision: ${result.decision}\n${reason}`;
}

export function opinionOf(kind: string, result: ReviewResult): Opinion {
  return { kind, decision: result.decision, body: renderReview(result), result };
}

/** A reviewer's return the planner ruled out, as the ok review it stands for, with the planner's reason. */
export function ruledOutOpinion(kind: string, review: ReviewResult, answer: string): Opinion {
  return opinionOf(kind, { ...review, decision: 'ok', reason: `The planner ruled the finding out: ${answer.trim()}` });
}

/** The documents a reviewer's round stores: the rendered review and the result it was rendered from. */
export function reviewDocuments(opinion: Opinion): DocumentDraft[] {
  const stored = reviewResultOf(opinion.kind.slice(REVIEWS.prefix.length));
  return [textDocument(opinion.kind, opinion.body), textDocument(stored.kind, stored.format(opinion.result))];
}

/** The documents the report stores: the report text and the model's parts it was rendered from. */
export function reportDocuments(text: string, result: ReviewReportResult): DocumentDraft[] {
  return [
    textDocument(ARTIFACTS.reviewReport.kind, text),
    textDocument(ARTIFACTS.reviewReportResult.kind, ARTIFACTS.reviewReportResult.format(result)),
  ];
}

/** The handoff note of a review: its summary list, or its decision when it gave none. */
export function summaryNote(result: ReviewResult): string {
  const lines = result.summary.length > 0 ? result.summary : [result.decision];
  const assumed = result.question?.trim() ? [`- ${assumedLine(result.question)}`] : [];
  return `${[...lines.map((line) => `- ${line}`), ...assumed].join('\n')}\n`;
}
