import { reviewAnswerDefinition, reviewDefinition } from '../../agent-result/definitions/review';
import { reviewReport } from '../../agent-result/definitions/review-report';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import type { CoveredRequirement } from '../../contract/documents/requirement-list';
import { resultPromptFor } from '../../agent-result/result-prompt';
import type { Subtask } from '../../contract/steps/subtask';
import type { ApartPlace } from '../../agent-result/definitions/plan/split-fields';
import { skillSection } from '../shared/prompts/skill-prompt';
import { oneLine } from '../shared/reports/report-text';
import { REVIEW_DIFF_PATH } from './input/review-diff';

/** The merge request summary prompt for a new chat: the decisions to copy, and the full result text. */
export function reportFollowUp(
  brief: string,
  implementation?: string | null,
  requirements?: { heading: string; body: string } | null,
): string {
  const lines = [
    'Write the merge request summary from the implementation and the three decisions copied below.',
    resultPromptFor(reviewReport, null),
    '',
  ];
  if (implementation?.trim()) {
    lines.push('Implementation:', implementation.trim(), '');
  }
  if (requirements) {
    lines.push(`${requirements.heading}:`, requirements.body, '');
  }
  lines.push(brief.trim());
  return lines.join('\n');
}

/** The Files outside the plan section of a review prompt: the files the change touches outside the task's own files. */
export function outsideSection(outside: string[]): { heading: string; body: string }[] {
  return outside.length > 0 ? [{ heading: 'Files outside the plan', body: outside.join('\n') }] : [];
}

/** The findings this run's planner ruled out, one line each: the reviewer, the time and the planner's words. Empty when none. */
export function ruledOutSection(entries: PlanChatEntry[]): { heading: string; body: string }[] {
  const lines = entries
    .filter((entry) => entry.kind === 'answer' && entry.finding === 'ruled-out')
    .map((entry) => `- ${reviewerOf(entry.from)}, ${entry.at}: ${oneLine(entry.text)}`);
  return lines.length > 0 ? [{ heading: 'Findings the planner ruled out', body: lines.join('\n') }] : [];
}

/** The reviewer an answer is about: `code-review-<name>` names it, and any other answer is the code review's. */
function reviewerOf(from: string | undefined): string {
  return from?.startsWith('code-review-') ? from.slice('code-review-'.length) : 'code review';
}

/** What a reviewer sees on the next round: its last finding, the answer of implement, and what to decide. */
export function exchangeSection(finding: string, answer: string | null): { heading: string; body: string } {
  return {
    heading: 'Your last finding and the answer of implement',
    body: [
      finding.trim(),
      '',
      answer?.trim() ? `Implement answered: ${answer.trim()}` : 'Implement gave no answer to this finding.',
      '',
      'Decide again. decision: ok when the answer holds; decision: return when your finding still holds, and say why. Give that one line in `reason`.',
    ].join('\n'),
  };
}

export function reviewResume(
  name: string,
  implement: string,
  reviewed: string,
  plan?: string,
  returned?: string | null,
  received: string | null = reviewDefinition(name).name,
  exchange?: { heading: string; body: string },
  outside: string[] = [],
  decided: { heading: string; body: string }[] = [],
): string {
  const note = (body: string): string => body.trim() || '- nothing recorded';
  const lines = [
    `Continue this ${name} review. This chat is only the ${name} angle.`,
    `The complete diff is ${REVIEW_DIFF_PATH}. Read it, and read the files in the working directory that this angle needs.`,
    'Implement and implement-improve have run since your last decision. What they did and why:',
    '',
    'Implement:',
    note(implement),
    '',
    'Implement improve:',
    note(reviewed),
    '',
    ...(returned?.trim() ? ['Last return:', returned.trim(), ''] : []),
    skillSection(`code-review/${name}`, 'Later round'),
    '',
    ...(exchange ? [`${exchange.heading}:`, exchange.body, ''] : []),
    resultPromptFor(exchange ? reviewAnswerDefinition(name) : reviewDefinition(name), exchange ? null : received),
  ];
  if (plan?.trim()) {
    lines.push('', 'Plan:', plan.trim());
  }
  for (const { heading, body } of [...outsideSection(outside), ...decided]) {
    lines.push('', `${heading}:`, body);
  }

  return lines.join('\n');
}

export function reviewContinue(
  name: string,
  received: string | null = reviewDefinition(name).name,
  decided: { heading: string; body: string }[] = [],
): string {
  return [
    `Continue this ${name} review. This chat is only the ${name} angle.`,
    'You were interrupted before the decision. Finish this review. Do not start over.',
    `The complete diff is ${REVIEW_DIFF_PATH}.`,
    ...decided.map(({ heading, body }) => `${heading}:\n${body}`),
    resultPromptFor(reviewDefinition(name), received),
  ].join('\n');
}

/** Finishes an interrupted report in its own chat, which has had the full result text. */
export const REPORT_CONTINUE = [
  'Continue this review report.',
  'You were interrupted before it was finished. Finish this report. Do not start over.',
  resultPromptFor(reviewReport, reviewReport.name),
].join('\n');

/** A plan item with the ids it covers, when the coverage holds it. */
function withCovers(item: string, coverage: readonly CoveredRequirement[] | null): string {
  const ids = (coverage ?? []).filter((entry) => entry.items.includes(item)).map((entry) => entry.id);
  return ids.length > 0 ? `${item} - covers: ${ids.join(', ')}` : item;
}

export function approvedChecklist(items: string[], coverage: readonly CoveredRequirement[] | null = null): string {
  return items.map((item) => `- ${withCovers(item, coverage)}`).join('\n');
}

/** The places the approved plan keeps apart, with why, after its checklist; empty when it keeps none. */
export function keptApartList(apart: ApartPlace[] = []): string {
  if (apart.length === 0) return '';
  return `\n\nKept apart by the plan:\n${apart.map((place) => `- ${place.file}: ${place.why}`).join('\n')}`;
}

/** What the requirements reviewer is asked about the subtasks of a split run. */
export const SUBTASK_PROOF_CHECK =
  "This run was split into the subtasks below. Check every requirement of the input against the merged diff first. Check every task's proof after that.";

/** What every reviewer is told when the epic's branch was rebased onto its base and a conflict was resolved. */
export function conflictResolutionSection(open: Pick<Subtask, 'id' | 'title' | 'status'>[]): {
  heading: string;
  body: string;
} {
  const tasks = open.map((task) => `- ${task.id}: ${task.title} (${task.status})`);
  return {
    heading: 'Conflict resolution',
    body: [
      "The epic's branch was rebased onto its base and a conflict was resolved. Judge what the resolution changed in the branch.",
      'The open tasks below still deliver their own requirements. A requirement an open task delivers is not missing in this review and is no reason to return.',
      ...tasks,
    ].join('\n'),
  };
}
