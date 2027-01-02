import type { RunEntity } from '../../../history/entities';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { askedUp } from '../../shared/questions/epic-copies';
import type { QuestionParts } from '../../../contract/api';
import type { Subtask } from '../../../contract/steps/subtask';
import { renderQuestions } from '../../research/record';
import { answered, openQuestions } from '../../shared/questions/answers';
import { withDecision } from '../../shared/visits/handoff';
import {
  askedParts,
  askerOf,
  NO_PLANNER_WORDS,
  type PlannerLine,
  type StoredQuestion,
} from '../../shared/questions/question-parts';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import { questionTask, withoutSkipped } from '../../shared/subtasks/subtask-question-line';

const flat = (text: string): string => text.trim().replace(/\s*\n\s*/g, ' ');

/**
 * The question of a subtask that the planner of the parent could not answer, in one line for the person who started
 * the run. With the planner's `words` of what must be decided, they follow the question. `askedAt` is the start of the pass, so each ask is its own event and an old answer never matches a new ask.
 */
export function questionFor(taskId: string, question: string, askedAt: string, words?: string): string {
  const text = flat(question);
  const said = words === undefined ? 'The planner gave no answer.' : `The planner cannot settle it: ${flat(words)}`;
  return `Subtask ${taskId} asks: ${text} ${said} (asked ${askedAt})`;
}

/** `askerOf` only checks that a part's `parentRunId` is a number; the question here is always a part's, and 0 stands for its epic. */
const PART_OF_AN_EPIC = 0;

/**
 * The question of a subtask with its parts, stored next to the text. The line of the epic's planner, when it said
 * something, follows the question in the text; every planner's line is a side of the parts.
 */
export function askedQuestion(
  taskId: string,
  question: string,
  askedAt: string,
  lines: PlannerLine[] = [],
  shown: Pick<QuestionParts, 'attachments' | 'approval' | 'ask'> = {},
): StoredQuestion {
  const words = lines.find((line) => line.who === 'epic planner' && line.text !== NO_PLANNER_WORDS)?.text;
  return {
    question: questionFor(taskId, question, askedAt, words),
    parts: askedParts(
      question,
      askedAt,
      { asker: askerOf({ key: taskId, taskId, parentRunId: PART_OF_AN_EPIC }, ''), ...shown },
      lines,
    ),
  };
}

/** The task and the stored answer of an open copy line; null while the line has no answer or names no task. */
function handedDown(line: string, stored: Map<string, string>): { id: string; answer: string } | null {
  const answer = (stored.get(line) ?? '').trim();
  const id = questionTask(line);
  return answer && id ? { id, answer } : null;
}

/** True when an open copy of a part's question has a stored answer that a pass hands down to its part. */
export function copyAnswered(body: string, answersBody: string): boolean {
  const stored = answered(answersBody);
  return openQuestions(body, []).some((line) => handedDown(line, stored) !== null);
}

/** What the parent run does with the questions it holds for whoever started it: it sends each answer down to its subtask. */
export class SplitQuestions {
  constructor(
    private readonly subtasks: SubtaskOps,
    private readonly documents: DocumentRepository,
  ) {}

  /** The ids of the tasks whose question has no answer yet. */
  pending(body: string, answersBody: string): string[] {
    const stored = answered(answersBody);
    return openQuestions(body, [])
      .filter((line) => !(stored.get(line) ?? '').trim())
      .flatMap((line) => questionTask(line) ?? []);
  }

  /**
   * Sends first every start of a part that the door refused as held (a task that `tasks` reads skipped is left alone: it
   * is started by no one), then every answered question to its subtask: a task that waits in research gets the Answer command, a task that
   * waits with needs gets a line in its handoff. A part that is held still keeps the answer, stored on it. Each answer is a decision in the contract with the time `at`, and its
   * question is closed. A question of a task that `tasks` reads skipped is dropped: it is handed to no one.
   */
  async deliver(
    parent: RunEntity,
    contract: string,
    body: string,
    answersBody: string,
    at: string,
    tasks: Subtask[],
  ): Promise<{ contract: string; body: string }> {
    for (const task of tasks.filter((item) => item.status !== 'skipped')) {
      const held = await this.subtasks.find(parent, task.id);
      if (held && (await this.subtasks.held(held))) await this.subtasks.sendHeld(parent, task, held);
    }
    const stored = answered(answersBody);
    const open: string[] = [];
    let current = contract;
    for (const line of withoutSkipped(openQuestions(body, []), tasks)) {
      const given = handedDown(line, stored);
      if (!given) {
        open.push(line);
        continue;
      }
      current = await this.handDown(parent, given.id, given.answer, at, current, { line });
    }
    return { contract: current, body: renderQuestions(open) };
  }

  /**
   * Sends an answer to the task it is for, and gives the contract with the answer as a decision with the time `at`. The
   * answer counts for the questions of the part that its copy stands for and that are still open, and for no other:
   * those the part recorded for `line`, or the `ids` of an ask the record did not hold when it was put. A copy with none
   * listed (a picture, a need, a refused start with no pending ask) starts the part again through the rerun, unless it is done. A copy the
   * part has no record of is read as before: a part that asks gets the answer, a part that waits with needs gets a line
   * in its handoff, and a part that is held keeps it, stored on it.
   */
  async handDown(
    parent: RunEntity,
    taskId: string,
    answer: string,
    at: string,
    contract: string,
    copy: { line?: string; ids?: string[] } = {},
  ): Promise<string> {
    const child = await this.subtasks.find(parent, taskId);
    if (child)
      await this.toPart(
        child,
        answer,
        copy.ids ?? (copy.line ? await askedUp(this.documents, child, copy.line) : undefined),
      );
    return withDecision(contract, taskId, answer, at);
  }

  private async toPart(child: RunEntity, answer: string, ids: string[] | undefined): Promise<void> {
    if (ids === undefined) {
      if (await this.subtasks.asking(child)) await this.subtasks.deliverAnswer(child, answer);
      else if ((await this.subtasks.needsOf(child)).length > 0) await this.subtasks.rerun(child, [answer]);
    } else if (ids.length === 0) {
      // A part that is busy keeps the start held until its drive ends; a part that is done has nothing to start again.
      if (child.status !== 'done') await this.subtasks.rerun(child, [answer]);
    } else {
      await this.subtasks.deliverAnswer(child, answer, ids);
    }
  }
}
