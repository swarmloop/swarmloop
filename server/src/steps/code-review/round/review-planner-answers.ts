import type { ReviewResult } from '../../../agent-result/definitions/review';
import { latestReview } from '../../../agent-result/stored-review';
import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import type { PipelineResult } from '../../../core/errors/pipeline-result';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { EventRepository } from '../../../history/documents/event.repository';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { DocumentDraft } from '../../../history/visits/visit';
import type { StepContext } from '../../step-core';
import type { Issue } from '../../contract/step-contract';
import { REVIEWS } from '../../contract/artifacts';
import { plannerWait } from '../../implement/asking/question';
import { gateCounts, stampGate } from '../../shared/visits/gate';
import { issueOf } from '../../shared/visits/handoff';
import { opinionOf, reviewDocuments, ruledOutOpinion, type Opinion } from '../report/record';
import { opinionSummary } from './result';
import { closeReview } from '../report/review-report';
import { returnToImplement } from './review-round';
import { REVIEWERS, type Reviewer } from '../report/reviewer';
import type { StepStatuses } from '../../../history/step-status';

/** The step name a reviewer's question is asked under: `code-review-<name>`. */
const STEP_PREFIX = 'code-review-';

/** What the round holds after the preparation and before any reviewer starts. */
interface RoundState {
  fingerprint: string;
  kept: Opinion[];
  recovered: DocumentDraft[];
  pending: Reviewer[];
}

/** What the run's plan chat held when the round settled: its entries, and the reviewers whose stored review counts for this tree. */
interface RoundChat {
  entries: PlanChatEntry[];
  counted: string[];
}

/** One finding question of the last round, with the review it is about and the planner's answer. */
interface FindingQuestion {
  reviewer: Reviewer;
  question: PlanChatEntry;
  review: ReviewResult;
  answer: PlanChatEntry | null;
  /** The planner escalated the question: the person who started the run holds it. */
  escalated: boolean;
}

/** What settling a round by its answers leaves: the visit is closed, or the round goes on without these reviewers. */
type AnswersOutcome = { closed: PipelineResult } | (RoundState & RoundChat & { taken: string[] });

/** The issue a reviewer's return and the planner's answer make for implement, or null when nothing goes back for it. */
function issueFor(reviewer: Reviewer, review: ReviewResult, answer: PlanChatEntry | null): Issue | null {
  const holds = review.decision === 'return' && answer?.finding !== 'ruled-out';
  const instruction = answer?.instruction?.trim();
  if (!holds && !instruction) return null;
  const parts = [
    ...(holds ? [review.review.trim()] : []),
    ...(answer ? [`The planner answered: ${answer.text.trim()}`] : []),
    ...(instruction ? [`The planner's instruction for implement: ${instruction}`] : []),
  ];
  const title = holds ? `${reviewer.name} returned the change` : `${reviewer.name}: the planner gave an instruction`;
  return issueOf(reviewer.name, title, parts.join('\n\n'));
}

/** The ok opinion of each reviewer whose return the planner ruled out, by reviewer name, with the planner's reason. */
function ruledOutOpinions(asked: FindingQuestion[]): Map<string, Opinion> {
  return new Map(
    asked
      .filter((item) => item.review.decision === 'return' && item.answer?.finding === 'ruled-out')
      .map((item): [string, Opinion] => [
        item.reviewer.name,
        ruledOutOpinion(item.reviewer.kind, item.review, item.answer?.text ?? ''),
      ]),
  );
}

/**
 * The finding questions of the last round that asked any, for reviews that still count, with their answers. Empty
 * when every answer was taken already.
 */
function lastQuestions(entries: PlanChatEntry[], stored: Map<string, ReviewResult>): FindingQuestion[] {
  const findings = entries.filter((entry) => entry.kind === 'question' && entry.about === 'finding');
  const last = findings.at(-1);
  if (!last) return [];
  // A question is named `ask-<step>-<attempt>`: the questions of one round end in the same attempt.
  const attempt = last.key.slice(`ask-${last.from}-`.length);
  const asked = findings.flatMap((question): FindingQuestion[] => {
    const reviewer = REVIEWERS.find((item) => `ask-${STEP_PREFIX}${item.name}-${attempt}` === question.key);
    const review = reviewer ? stored.get(reviewer.name) : undefined;
    const answer = entries.find((entry) => entry.kind === 'answer' && entry.key === `answer-${question.key}`);
    const escalated = entries.some((entry) => entry.kind === 'escalation' && entry.key === `escalate-${question.key}`);
    return reviewer && review ? [{ reviewer, question, review, answer: answer ?? null, escalated }] : [];
  });
  return asked.every((item) => item.answer?.state === 'taken') ? [] : asked;
}

/** Settles a code-review round by the planner's answers to the questions it asked, so no reviewer runs again for them. */
export class ReviewPlannerAnswers {
  constructor(
    private readonly documents: DocumentRepository,
    private readonly events: EventRepository,
    private readonly chat?: PlanChatStore,
    private readonly statuses?: StepStatuses,
  ) {}

  /**
   * The round as it is when the last round asked no question about a finding, or its answers are taken. With a question not yet
   * answered the visit closes waiting. With all answered, a return that stands, or an instruction, closes the visit as a
   * return to implement; otherwise the reviewers whose finding was ruled out go on as ok reviews. A ruled-out finding is stored
   * as an ok review for the tree it judged, whichever way the round goes.
   */
  async settle(ctx: StepContext, round: RoundState): Promise<AnswersOutcome> {
    if (!this.chat) return { ...round, taken: [], entries: [], counted: [] };
    const { opened } = ctx;
    const stored = await this.countedReviews(ctx, round.fingerprint);
    const { entries } = await this.chat.read(opened.run.key);
    const chat: RoundChat = { entries, counted: [...stored.keys()] };
    const asked = lastQuestions(entries, stored);
    if (asked.length === 0) return { ...round, ...chat, taken: [] };
    const open = asked.find((item) => !item.answer);
    if (open) {
      // A question the planner escalated waits for the person, as it did: only the others wait for the planner.
      const wait = open.escalated
        ? {
            route: { to: 'wait' as const, reason: 'questions are open' },
            summary: `${opened.startedAt} code-review waiting\n${open.question.text}`,
          }
        : plannerWait(opened.run, {
            step: `${STEP_PREFIX}${open.reviewer.name}`,
            startedAt: opened.startedAt,
            question: open.question.text,
          });
      return { closed: await closeReview(ctx, wait.route, wait.summary, [], null) };
    }
    const taken = asked.flatMap((item) => (item.answer ? [item.answer.key] : []));
    const ruledOut = ruledOutOpinions(asked);
    // The ruled-out reviewers read done in the write that takes the answer, before any branch below.
    await this.statuses?.ruledOut(
      opened.run,
      [...ruledOut.keys()].map((name) => `${STEP_PREFIX}${name}`),
    );
    const ruledOutDocuments = [...ruledOut.values()].flatMap(reviewDocuments);
    const issues = REVIEWERS.flatMap((reviewer) => {
      const review = stored.get(reviewer.name);
      const answer = asked.find((item) => item.reviewer === reviewer)?.answer ?? null;
      const issue = review ? issueFor(reviewer, review, answer) : null;
      return issue ? [issue] : [];
    });
    if (issues.length > 0) {
      const opinions = [...stored].map(([name, review]) => ruledOut.get(name) ?? opinionOf(REVIEWS.of(name), review));
      const closed = await returnToImplement(this.events, ctx, {
        issues,
        kinds: issues.map((issue) => REVIEWS.of(issue.source)),
        line: `${opened.startedAt} code-review waiting\n${opinionSummary(opinions)}`,
        documents: ruledOutDocuments,
        call: null,
      });
      // The ruled-out reviews are stamped before the answers are taken, so a visit that dies after this reads them again.
      for (const opinion of ruledOut.values()) {
        await stampGate(this.documents, opened.run, opinion.kind, round.fingerprint);
      }
      await this.take(opened.run.key, taken);
      return { closed };
    }
    const opinions = [...ruledOut.values()];
    const settled = new Set(opinions.map((item) => item.kind));
    return {
      fingerprint: round.fingerprint,
      // A retried visit keeps the stored return of a reviewer: the ok opinion replaces it.
      kept: [...round.kept.filter((item) => !settled.has(item.kind)), ...opinions],
      recovered: [...round.recovered, ...ruledOutDocuments],
      pending: round.pending.filter((reviewer) => !settled.has(reviewer.kind)),
      taken,
      ...chat,
    };
  }

  /** Marks the answers as taken: the visit that used them is closed, so a visit that died reads them again. */
  async take(key: string, answers: string[]): Promise<void> {
    if (answers.length > 0) await this.chat?.markTaken(key, answers);
  }

  /** The reviews of the run that count for this head, by reviewer. */
  private async countedReviews(ctx: StepContext, fingerprint: string): Promise<Map<string, ReviewResult>> {
    const { run } = ctx.opened;
    const reviews = new Map<string, ReviewResult>();
    for (const reviewer of REVIEWERS) {
      const review = (await gateCounts(this.documents, run, reviewer.kind, fingerprint))
        ? await latestReview(this.documents, run.key, reviewer.name)
        : null;
      if (review) reviews.set(reviewer.name, review);
    }
    return reviews;
  }
}
