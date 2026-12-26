import type { Subtask } from '../../contract/steps/subtask';
import { plan } from '../../agent-result/definitions/plan/plan';
import { starterAnswer } from '../../agent-result/definitions/starter/answer';
import { resultPromptFor } from '../../agent-result/result-prompt';
import { skillSection } from '../shared/prompts/skill-prompt';

/** The prompt that finishes an interrupted plan in the same chat, which already holds the plan result prompt. */
export function planContinue(): string {
  return [
    'You were interrupted before the plan was done. Finish it. Do not start over.',
    resultPromptFor(plan, plan.name),
  ].join('\n');
}

export function planFollowUp(answers: string, resultText: string, heading = 'Answers:'): string {
  const lines: string[] = [];
  if (answers.trim()) {
    lines.push(heading, answers.trim(), '');
  }
  lines.push(resultText);
  return lines.join('\n');
}

/** The core's rule to decide what the planner holds; the cases that go up are `escalateWhatYouDoNotHold`'s. */
function decideWhatYouHold(): string {
  return skillSection('plan', 'Decide what you hold');
}

/** The cases that go up, and how the `escalate` field passes them, for the planner results that have `escalate`. */
function escalateWhatYouDoNotHold(): string {
  return [
    skillSection('plan', 'Pass up what you do not hold'),
    skillSection('plan', 'Escalate what you do not hold'),
  ].join('\n\n');
}

/** The heading before a person's messages in a planner prompt. */
export const PERSON_WORDS = "The person's words:";

/** What the planner is told in its own chat when a person wrote to it. */
export function planChatFollowUp(messages: readonly { text: string }[], resultText: string, subtask = false): string {
  const guidance = [skillSection('plan', 'Answer a person'), decideWhatYouHold(), escalateWhatYouDoNotHold()].join(
    '\n\n',
  );
  const words = messages.map((message) => message.text.trim()).join('\n\n');
  return planFollowUp(words, [guidance, ...subtaskScope(subtask), resultText].join('\n\n'), PERSON_WORDS);
}

/** The rule of a subtask's planner, when a person writes to it: it changes its own task only. */
function subtaskScope(subtask: boolean): string[] {
  return subtask ? [skillSection('plan', 'Plan one task of an epic')] : [];
}

/** What the planner is told in its own chat when a person wrote to a run that no step drives: it answers, resumes or replays. */
export function planChatTakes(messages: readonly { text: string }[], resultText: string, subtask = false): string {
  const words = messages.map((message) => message.text.trim()).join('\n\n');
  return [
    skillSection('plan', 'Answer a person'),
    decideWhatYouHold(),
    escalateWhatYouDoNotHold(),
    ...subtaskScope(subtask),
    skillSection('plan', 'No step runs'),
    `${PERSON_WORDS}\n${words}`,
    resultText,
  ].join('\n\n');
}

/** What the planner is told in its own chat when a person wrote to a run that already implemented. */
export function planChatAmends(messages: readonly { text: string }[], resultText: string, subtask = false): string {
  return planChatFollowUp(
    messages,
    [skillSection('plan', 'Amend an implemented plan'), resultText].join('\n\n'),
    subtask,
  );
}

/** What the planner is told in its own chat when a person wrote to a split run whose tasks started. */
export function planChatAddsTasks(messages: readonly { text: string }[], resultText: string): string {
  return planChatFollowUp(messages, [skillSection('plan', 'Add tasks to a started split'), resultText].join('\n\n'));
}

/** The tasks of the run with their state, as the planner is shown them when it may act on them. */
export function taskLines(tasks: Subtask[]): string {
  return tasks
    .map((task) => `- ${task.id} (${task.status}): ${task.title}; depends: ${task.depends.join(', ') || 'none'}`)
    .join('\n');
}

/**
 * What the parent's planner is asked in its own chat when a subtask has questions. With `tasks` it may act on the
 * task list too; without them it sends the decisions only.
 */
export function subtaskAsks(
  task: Subtask,
  questions: string,
  contract: string,
  received: string | null,
  tasks?: Subtask[],
): string {
  return [
    `Subtask ${task.id} asks:`,
    questions.trim(),
    '',
    `The task: ${task.title}`,
    task.description,
    '',
    'The contract now:',
    contract.trim() || '(empty)',
    '',
    skillSection('plan', 'Answer a subtask'),
    '',
    ...(tasks ? ['The tasks now:', taskLines(tasks), '', skillSection('plan', 'Act on the task list'), ''] : []),
    decideWhatYouHold(),
    '',
    escalateWhatYouDoNotHold(),
    '',
    resultPromptFor(starterAnswer, received),
  ].join('\n');
}

/** What the planner is asked in its own chat when a step of the run has a question it could not settle. */
export function planAnswersStep(step: string, question: string, resultText: string): string {
  return [
    `The ${step} step asks:`,
    question.trim(),
    '',
    skillSection('plan', 'Answer a step'),
    '',
    decideWhatYouHold(),
    '',
    escalateWhatYouDoNotHold(),
    '',
    resultText,
  ].join('\n');
}

/** What the planner is asked in its own chat when its escalated question was answered; the answer carries its own head, naming who decided it. */
export function planReadsAnswer(
  step: string,
  question: string,
  escalation: string,
  answer: string,
  resultText: string,
): string {
  return [
    `You escalated a question of the ${step} step to the person who started the run:`,
    escalation.trim(),
    '',
    `The ${step} step had asked:`,
    question.trim(),
    '',
    'The answer, headed with who decided it:',
    answer.trim(),
    '',
    skillSection('plan', 'Give a decided answer'),
    '',
    resultText,
  ].join('\n');
}
