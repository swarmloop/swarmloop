import { resumableChat } from '../../../agent/run/session';
import { agentFor } from '../../../config/agents/agents';
import type { SwarmloopEnv } from '../../../config/env/env';
import type { Clock } from '../../../core/clock';
import type { PlanChatEntry } from '../../../contract/backlog/plan-chat';
import { ASKS_PLANNER_WORDS, REASON } from '../../../contract/states/run-state';
import { isSubtask } from '../../../contract/steps/subtask';
import type { RunEntity } from '../../../history/entities';
import type { AgentStepRepository } from '../../../history/visits/agent-step.repository';
import type { PlanChatStore, StepAnswer } from '../../../history/backlog/plan-chat.store';
import type { StepResult } from '../../contract/step-contract';

/** The heading before the planner's answer in a prompt. */
const ANSWER_HEADING = 'Answer from the planner';

const DECIDE_LINE =
  'This answers the question you asked. Decide any further open choice yourself, and do not ask again: name the choice in `summary` as an assumption.';

const LATER_HOLDS_LINE = 'Where two of these answers differ, the later one holds.';

const BEFORE_REVISION_LINE =
  'This answer was given before the plan was last revised. Where the two differ, the plan holds.';

/** The steps of a subtask whose questions the planner of its parent takes when its own planner escalates them. */
export const SUBTASK_ASKING_STEPS: readonly string[] = ['implement', 'implement-improve'];

/**
 * True when the run has someone to ask: its own planner, and for a subtask only at the steps that ask. A run that never planned, such as a
 * review of another branch, has no planner chat and asks no one.
 */
export async function mayAsk(
  run: RunEntity,
  chat: PlanChatStore | undefined,
  place: { root: string; env: SwarmloopEnv; steps: AgentStepRepository },
): Promise<boolean> {
  if (!chat) return false;
  if (isSubtask(run) && !SUBTASK_ASKING_STEPS.includes(run.currentStep)) return false;
  const { runtime } = agentFor(place.env, run, 'plan');
  const got = await resumableChat(place.steps, place.root, run.key, 'plan', runtime);
  return Boolean(got?.chatId);
}

/** The planner's answers to this step's questions that the step did not read yet, oldest first; none without a chat. */
export async function readAnswers(chat: PlanChatStore | undefined, key: string, step: string): Promise<StepAnswer[]> {
  return (await chat?.answersFor(key, step)) ?? [];
}

/** The answers are read once: the step marks them taken after its launch returned, so a launch that died reads them again. */
export async function takeAnswers(
  chat: PlanChatStore | undefined,
  key: string,
  answers: PlanChatEntry[],
): Promise<void> {
  if (answers.length > 0)
    await chat?.markTaken(
      key,
      answers.map((answer) => answer.key),
    );
}

/**
 * The answers as a section of a prompt. One answer is its text; several are their texts, oldest first, with a line
 * that the later one holds where two differ. An answer given before the plan's last revision gets a line that the plan
 * holds where they differ, unless `markOlder` is false, as in a conflict prompt.
 */
export function answerSection(answers: StepAnswer[], markOlder = true): { heading: string; body: string } {
  const texts = answers.map((answer) => {
    const text = answer.text.trim();
    return markOlder && answer.beforeRevision ? `${text}\n\n${BEFORE_REVISION_LINE}` : text;
  });
  const lines = texts.length > 1 ? [...texts, LATER_HOLDS_LINE] : texts;
  return { heading: ANSWER_HEADING, body: `${lines.join('\n\n')}\n\n${DECIDE_LINE}` };
}

/** A choice the step made itself, for the handoff. */
export function assumedLine(question: string): string {
  return `assumed: ${question.trim().replace(/\s*\n\s*/g, ' ')}`;
}

/** The handoff text with the assumption after it, when the step made one. */
export function withAssumed(handoff: string, question: string | undefined): string {
  return question?.trim() ? `${handoff.trimEnd()}\n${assumedLine(question)}` : handoff;
}

/** What a step that asks needs to say who asked and when. */
interface QuestionAsk {
  chat: PlanChatStore;
  clock: Clock;
  step: string;
  /** The attempt that asked: it names the question, so a replay of the attempt asks once. */
  attemptId: string;
  startedAt: string;
  question: string;
  /** What the question is about, when it is about a reviewer's finding. */
  about?: 'finding';
}

/**
 * Records the question in the plan chat and gives the result of a step that waits for the planner. Nothing is
 * committed and no container is held: the server takes the question to the planner and starts the step again.
 */
export async function waitForPlanner(run: RunEntity, ask: QuestionAsk): Promise<StepResult> {
  await ask.chat.appendEntry(run.key, {
    key: `ask-${ask.step}-${ask.attemptId}`,
    role: 'planner',
    kind: 'question',
    from: ask.step,
    text: ask.question.trim(),
    at: ask.clock.iso(),
    state: 'pending',
    ...(ask.about ? { about: ask.about } : {}),
  });
  return plannerWait(run, ask);
}

/** The wait of a step whose question is with the planner: its route and the line of its visit. */
export function plannerWait(run: RunEntity, ask: Pick<QuestionAsk, 'step' | 'startedAt' | 'question'>): StepResult {
  const reason = `${ask.step} ${ASKS_PLANNER_WORDS}`;
  return {
    route: {
      to: 'wait',
      code: REASON.asksPlanner,
      reason: isSubtask(run) ? `${reason}: ${ask.question.trim()}` : reason,
    },
    summary: `${ask.startedAt} ${reason}\n${ask.question.trim()}`,
    outputs: [],
  };
}
