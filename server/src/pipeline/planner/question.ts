import type { Clock } from '../../core/clock';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import type { OpenedStep } from '../../steps/step-run';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import { replyEscalation } from '../../steps/shared/planning/reply-escalation';
import { planAnswersStep, planReadsAnswer } from '../../steps/plan/plan.prompts';
import { planReplyFor, type PlanReplyResult } from '../../agent-result/definitions/plan/reply';
import { resultPromptFor } from '../../agent-result/result-prompt';
import { recordPlannerAnswer } from './approval-record';

/** What the planner left of a step's question: an answer, an escalation for the person, or nothing usable. */
type QuestionOutcome =
  | { kind: 'answered' | 'none' }
  /** The door refused the planner's turn: `sameInput` when it is the same input again, not a limit or another refusal. */
  | { kind: 'refused'; sameInput: boolean }
  | { kind: 'escalated'; escalation: PlanChatEntry };

/** What a question turn needs. */
interface QuestionDeps {
  chat: PlanChatStore;
  conversation: PlanConversation;
  clock: Clock;
  documents: DocumentRepository;
}

/**
 * A visit of the plan step that no step holds: the run waits, so the visit is its own and starts now.
 * It holds no visits of the run: nothing a planner turn runs reads them.
 */
export function openedFor(run: RunEntity, clock: Clock): OpenedStep {
  return {
    run: { ...run, stepStartedAt: null },
    attemptId: '',
    prior: null,
    previousStep: run.currentStep,
    previousStatus: run.status,
    started: clock.now(),
    startedAt: clock.iso(),
    stats: [],
  };
}

const plainAnswer = planReplyFor({ split: false, subtask: false, answerOnly: true });
const findingAnswer = planReplyFor({ split: false, subtask: false, answerOnly: true, finding: true });

/** An answer to a question about a reviewer's finding also decides the finding. */
const answerOnly = (question: PlanChatEntry) => (question.about === 'finding' ? findingAnswer : plainAnswer);

export const hasReply = (value: unknown): string[] =>
  (value as PlanReplyResult).reply.trim() ? [] : ['reply: give the answer'];

/** The planner's answer to the step that asked, kept for the step to read once and, as any answer, in the record of answers. */
async function recordAnswer(
  deps: QuestionDeps,
  run: RunEntity,
  question: PlanChatEntry,
  reply: PlanReplyResult,
): Promise<void> {
  const instruction = reply.instruction?.trim();
  await deps.chat.appendEntry(run.key, {
    key: `answer-${question.key}`,
    role: 'planner',
    text: reply.reply.trim(),
    at: deps.clock.iso(),
    // Only a step reads an answer (by `from`); the answer to a person's message has no reader and stays a plain chat line.
    state: question.from ? 'pending' : 'taken',
    kind: 'answer',
    ...(question.from ? { from: question.from } : {}),
    ...(reply.finding ? { finding: reply.finding } : {}),
    ...(instruction ? { instruction } : {}),
  });
  if (question.from)
    await recordPlannerAnswer(
      deps.documents,
      run,
      { ...question, from: question.from },
      reply.reply.trim(),
      deps.clock.iso(),
    );
}

/**
 * Asks the run's planner the question of a step, in the planner's own chat, for an answer only. An answer is recorded
 * for the step and the question is taken. An escalation is recorded as pending for the person who started the run and
 * the question is taken: the person's answer comes back through the planner. Without a usable reply nothing is written.
 */
export async function askPlanner(
  deps: QuestionDeps,
  run: RunEntity,
  question: PlanChatEntry,
): Promise<QuestionOutcome> {
  const shape = answerOnly(question);
  const visit = await deps.conversation.visit(
    openedFor(run, deps.clock),
    (received) => planAnswersStep(question.from ?? 'a step', question.text, resultPromptFor(shape, received)),
    shape,
    hasReply,
    [question.text],
    undefined,
    false,
    'answer-reviewer',
  );
  if (!visit) return { kind: 'none' };
  if ('refused' in visit) return { kind: 'refused', sameInput: visit.refused.kind === 'same-input' };
  const reply = visit.value as PlanReplyResult;
  const escalation = replyEscalation(reply.escalate, question, deps.clock.iso());
  if (escalation) {
    await deps.chat.appendEntry(run.key, escalation);
    await deps.chat.markTaken(run.key, [question.key]);
    return { kind: 'escalated', escalation };
  }
  await recordAnswer(deps, run, question, reply);
  await deps.chat.markTaken(run.key, [question.key]);
  return { kind: 'answered' };
}

/**
 * The planner reads the person's answer to the question it escalated, in its own chat, and gives the step the decision.
 * The decision is recorded for the step; the caller closes the escalation. Without a usable reply nothing is written.
 */
export async function readPersonAnswer(
  deps: QuestionDeps,
  run: RunEntity,
  escalation: PlanChatEntry,
  question: PlanChatEntry,
  person: string,
): Promise<QuestionOutcome> {
  const shape = answerOnly(question);
  const visit = await deps.conversation.visit(
    openedFor(run, deps.clock),
    (received) =>
      planReadsAnswer(
        escalation.from ?? 'a step',
        question.text,
        escalation.text,
        person,
        resultPromptFor(shape, received),
      ),
    shape,
    hasReply,
    [question.text, escalation.text, person],
    undefined,
    false,
    'answer-person',
  );
  if (!visit) return { kind: 'none' };
  if ('refused' in visit) return { kind: 'refused', sameInput: visit.refused.kind === 'same-input' };
  await recordAnswer(deps, run, question, visit.value as PlanReplyResult);
  return { kind: 'answered' };
}
