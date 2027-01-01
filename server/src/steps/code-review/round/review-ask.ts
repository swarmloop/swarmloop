import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { DocumentDraft } from '../../../history/visits/visit';
import type { PipelineResult } from '../../../core/errors/pipeline-result';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import { withInstructions } from '../../plan/record';
import { renderQuestions } from '../../research/record';
import { answered, openQuestions, renderAnswers } from '../../shared/questions/answers';
import { askPerson, type PersonHeld } from '../../shared/questions/person-questions';
import { giveBackAnswers } from '../../shared/questions/answer-record';
import { reviewParts, type AnsweredQuestion, type StoredQuestion } from '../../shared/questions/question-parts';
import { askedReviewer } from '../../shared/review-rounds/reviewer-labels';
import { issueOf, returnNotes, textDocument } from '../../shared/visits/handoff';
import type { Exchange } from './review-exchange';
import { REVIEWERS } from '../report/reviewer';
import { opinionOf, reviewDocuments, ruledOutOpinion, type Opinion } from '../report/record';
import { routeReview } from './review-round';
import { latestReview } from '../../../agent-result/stored-review';
import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import type { EventRepository } from '../../../history/documents/event.repository';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import { reviewAnswerKey } from '../../shared/review-rounds/review-answer-key';
import { closeReview, type ReportCall } from '../report/review-report';
import type { Finished, Reviewer, Usage } from '../report/reviewer';
import type { StepStatuses } from '../../../history/step-status';
import { stampGate } from '../../shared/visits/gate';
import { oneLine } from '../../shared/reports/report-text';

/**
 * One line for the person: the reviewer, its finding of this round and the answer of implement to the finding before.
 * `askedAt` makes the ask its own event.
 */
function questionFor(reviewer: string, finding: string, answer: string | null, askedAt: string): string {
  const given = answer?.trim() ? oneLine(answer) : 'nothing';
  return `${reviewer} still returns: ${oneLine(finding)} Implement answered the finding before: ${given}. Which holds? (asked ${askedAt})`;
}

/**
 * One ask per reviewer that saw an answer of implement and decided return again in this round, on any head.
 * A kept or recovered opinion is not asked about: only a decision this round made counts.
 */
export function reviewAsks(
  exchanges: ReadonlyMap<string, Exchange>,
  finished: Finished[],
  askedAt: string,
): StoredQuestion[] {
  return finished.flatMap((item) => {
    const exchange = exchanges.get(item.reviewer.name);
    const result = item.parsed?.decision === 'return' ? item.parsed.result : null;
    return exchange && result
      ? [
          {
            question: questionFor(item.reviewer.name, result.review, exchange.answer, askedAt),
            parts: reviewParts(item.reviewer.name, exchange.answer, result, askedAt),
          },
        ]
      : [];
  });
}

/** What the visit that asks keeps: the reviews it recorded, the report's call and its usage. */
interface AskCarried {
  documents: DocumentDraft[];
  call: ReportCall | null;
  usage: Usage;
}

/**
 * Puts the reviewers' questions to the person through the one writer: the reviews as the reviewers gave them, and the
 * questions as the document the answers close. A question the person answered before is not put again: its answer
 * settles the review as a person's answer does, at once when every question was answered before, and otherwise with
 * the answers it wrote for the questions that wait.
 */
export async function askReviewer(
  ctx: StepContext,
  asks: StoredQuestion[],
  answered: AnsweredQuestion[],
  carried: AskCarried,
  documents: DocumentRepository,
): Promise<PipelineResult> {
  let held: PersonHeld = { lines: [], parts: [], answered };
  const known: { ask: StoredQuestion; answer: string }[] = [];
  for (const ask of asks) {
    const result = askPerson(held, ask);
    if (result.kind === 'asked') held = { ...held, lines: result.lines, parts: result.parts };
    else known.push({ ask, answer: result.answer });
  }
  const body = renderQuestions(asks.map((ask) => ask.question));
  if (held.lines.length === 0) {
    const pairs = known.map(({ ask, answer }): [string, string] => [ask.question, answer]);
    return settleAnswers(ctx, { body, id: 0 }, renderAnswers(pairs), documents, undefined, carried);
  }
  // The record already holds these answers: only the answers document gets them, so the record keeps the time of the answer.
  await giveBackAnswers(
    documents,
    ctx.opened.run,
    known.map(({ ask, answer }): [string, string] => [ask.question, answer]),
  );
  return closeReview(
    ctx,
    { to: 'wait', reason: 'questions are open' },
    `${ctx.opened.startedAt} code-review waiting\n${body}`,
    [
      ...carried.documents,
      textDocument(ARTIFACTS.reviewQuestions.kind, body),
      textDocument(ARTIFACTS.questionParts.kind, ARTIFACTS.questionParts.format(asks)),
    ],
    carried.call,
    carried.usage,
  );
}

/**
 * Runs first. Null when the review holds no question; otherwise the result of settling the questions it holds.
 * It reads the stored documents of the run, so a review that holds no question reads nothing but them.
 */
export async function settleAsked(
  ctx: StepContext,
  documents: DocumentRepository,
  planner?: SubtaskPlanner,
): Promise<PipelineResult | null> {
  const stored = await documents.listDocuments(ctx.opened.run.id);
  const newest = (kind: string) => [...stored].reverse().find((item) => item.kind === kind);
  const latest = (kind: string): string => newest(kind)?.body ?? '';
  const asked = latest(ARTIFACTS.reviewQuestions.kind);
  if (!asked.trim()) {
    return null;
  }
  return settleAnswers(
    ctx,
    { body: asked, id: newest(ARTIFACTS.reviewQuestions.kind)?.id ?? 0 },
    latest(ARTIFACTS.answers.kind),
    documents,
    planner,
  );
}

/**
 * What a subtask's review settles with besides the person's answers: the chat of its planner's typed answers, the
 * events, and the chat as the round read it, with the reviewers whose stored review counts for this tree.
 */
interface SubtaskPlanner {
  chat: PlanChatStore;
  events: EventRepository;
  entries: PlanChatEntry[];
  counted: string[];
  fingerprint: string;
  statuses?: StepStatuses;
}

/** The epic planner's typed answer to these questions, when it gave one that is not taken yet. */
function typedAnswer(entries: PlanChatEntry[], askId: number): PlanChatEntry | null {
  const answerKey = reviewAnswerKey(askId);
  return entries.find((entry) => entry.key === answerKey && entry.state === 'pending' && entry.finding) ?? null;
}

/**
 * The planner ruled out the findings it was asked about: those returns stand as ok reviews with its reason and the
 * questions close. A return of a reviewer that asked nothing stays a return and goes to implement; with none left the
 * round goes on as an ok round. A ruled-out review that counts for this tree is stamped for it, as the run's planner's are.
 */
async function closeRuledOut(
  ctx: StepContext,
  documents: DocumentRepository,
  planner: SubtaskPlanner,
  answer: PlanChatEntry,
  asked: ReadonlySet<string | null>,
): Promise<PipelineResult> {
  const { key } = ctx.opened.run;
  const opinions: Opinion[] = [];
  const ruled: Reviewer[] = [];
  for (const reviewer of REVIEWERS) {
    const review = await latestReview(documents, key, reviewer.name);
    if (!review) continue;
    if (review.decision === 'return' && asked.has(reviewer.name)) {
      ruled.push(reviewer);
      opinions.push(ruledOutOpinion(reviewer.kind, review, answer.text));
    } else {
      opinions.push(opinionOf(reviewer.kind, review));
    }
  }
  const closed = await routeReview(
    planner.events,
    ctx,
    opinions,
    [textDocument(ARTIFACTS.reviewQuestions.kind, ''), ...opinions.flatMap(reviewDocuments)],
    null,
    false,
    { tokensIn: 0, tokensOut: 0, usd: 0, samples: [] },
  );
  for (const reviewer of ruled) {
    if (planner.counted.includes(reviewer.name)) {
      await stampGate(documents, ctx.opened.run, reviewer.kind, planner.fingerprint);
    }
  }
  await planner.statuses?.ruledOut(
    ctx.opened.run,
    ruled.map((reviewer) => `code-review-${reviewer.name}`),
  );
  await planner.chat.markTaken(key, [answer.key]);
  return closed;
}

/**
 * Settles the questions of the review. With one still open it waits. When the person answered all of them, each
 * decision goes into the requirements as an instruction a person added, the questions are closed, and the run goes
 * back to implement with the finding and the decision.
 */
async function settleAnswers(
  ctx: StepContext,
  asked: { body: string; id: number },
  answersBody: string,
  documents: DocumentRepository,
  planner?: SubtaskPlanner,
  carried?: AskCarried,
): Promise<PipelineResult> {
  const questionsBody = asked.body;
  const stored = answered(answersBody);
  const questions = openQuestions(questionsBody, []);
  if (questions.some((question) => !(stored.get(question) ?? '').trim())) {
    return closeReview(
      ctx,
      { to: 'wait', reason: 'questions are open' },
      `${ctx.opened.startedAt} code-review waiting\n${questionsBody}`,
      [],
      null,
    );
  }
  const typed = planner ? typedAnswer(planner.entries, asked.id) : null;
  if (typed?.finding === 'ruled-out' && planner) {
    return closeRuledOut(ctx, documents, planner, typed, new Set(questions.map((question) => askedReviewer(question))));
  }
  let requirements = (await ctx.reread(ARTIFACTS.requirements)) ?? '';
  const issues = questions.map((question) => {
    const decision = (stored.get(question) ?? '').trim();
    requirements = withInstructions(
      requirements,
      `A person decided on the code review: ${question} - ${decision}`,
      false,
    );
    const reviewer = askedReviewer(question) ?? 'code-review';
    return issueOf(reviewer, `${reviewer} returned the change`, `${question}\nThe person decided: ${decision}`);
  });
  const closed = await closeReview(
    ctx,
    { to: 'return', step: 'implement', issues },
    `${ctx.opened.startedAt} code-review waiting\n${questions.length} questions answered`,
    [
      ...(carried?.documents ?? []),
      textDocument(ARTIFACTS.requirements.kind, requirements),
      textDocument(ARTIFACTS.reviewQuestions.kind, ''),
      returnNotes(issues),
      textDocument(ARTIFACTS.issues.kind, ARTIFACTS.issues.format(issues)),
    ],
    carried?.call ?? null,
    carried?.usage,
  );
  if (typed && planner) await planner.chat.markTaken(ctx.opened.run.key, [typed.key]);
  return closed;
}
