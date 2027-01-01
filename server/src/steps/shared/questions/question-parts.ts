import type { QuestionParts } from '../../../contract/api';
import type { ReviewResult } from '../../../agent-result/definitions/review';
import { isSubtask } from '../../../contract/steps/subtask';
import type { RunEntity } from '../../../history/entities';

/** A question that waits for a person: the text answers are matched on, and the same question in parts. */
export interface StoredQuestion {
  question: string;
  parts: QuestionParts;
}

/** A question the backlog's planner passed on to the person: the question's text, the planner's one line and when. */
export interface PassedOn {
  question: string;
  line: string;
  at: string;
}

/** One planner's words on a question that went up the chain. */
export interface PlannerLine {
  who: string;
  text: string;
}

/** A question a person answered: who asked, what was decided, the answer and when. */
export interface AnsweredQuestion {
  asker: string;
  decide: string;
  answer: string;
  at: string;
  /** The routes of the images the question showed, joined; missing for a question with none. */
  images?: string;
}

/** Who asked and the plan chat entry the question came from. */
type QuestionSource = Pick<QuestionParts, 'asker' | 'entry' | 'attachments' | 'approval' | 'ask'>;

const NO_ANSWER = 'Implement did not answer this point';

/** What a planner's line says when it gave no words. */
export const NO_PLANNER_WORDS = 'The planner gave no answer.';

/**
 * The parts of a review disagreement. The reviewer side comes from the structured result only: the marks that are
 * not met as `<id> is <missing|partial>: <note>`, else the reviewer's reason. The implement side is the answer of
 * implement to the finding before. The full text is the review of this round.
 */
export function reviewParts(
  reviewer: string,
  answer: string | null,
  result: ReviewResult,
  askedAt: string,
): QuestionParts {
  const unmet = (result.requirements ?? []).filter((mark) => mark.status !== 'met');
  const point = unmet.length > 0 ? unmet.map((mark) => `${mark.id} is ${mark.status}`) : [reasonOf(result)];
  const reviewerSide =
    unmet.length > 0 ? unmet.map((mark) => `${mark.id} is ${mark.status}: ${mark.note.trim()}`) : point;
  return {
    decide: `Is the ${reviewer} review right that ${point.join(', ')}?`,
    sides: [
      { who: reviewer, text: reviewerSide.join('\n') },
      { who: 'implement', text: answer?.trim() || NO_ANSWER },
    ],
    full: result.review.trim(),
    askedAt,
    asker: `code-review-${reviewer}`,
  };
}

function reasonOf(result: ReviewResult): string {
  return result.reason?.trim() || 'the change still needs a fix';
}

/** The parts of a subtask question the planner could not answer, and of a refused `needs:`. */
export function askedParts(
  question: string,
  askedAt: string,
  source: QuestionSource = {},
  lines: PlannerLine[] = [],
): QuestionParts {
  return {
    decide: question.trim(),
    sides: lines.length > 0 ? lines : [{ who: 'planner', text: NO_PLANNER_WORDS }],
    full: '',
    askedAt,
    ...source,
  };
}

/** Who asks for a run: `subtask:<taskId>` for a subtask, whatever its step, else the step's name. */
export function askerOf(run: Pick<RunEntity, 'key' | 'taskId' | 'parentRunId'>, step: string): string {
  return isSubtask(run) ? `subtask:${run.taskId ?? run.key}` : step;
}

/** True when a question is one a part asked and the run only shows: its asker is a part other than the run itself. */
export function isPartQuestion(parts: Pick<QuestionParts, 'asker'> | undefined, ownAsker: string): boolean {
  const asker = parts?.asker ?? '';
  return asker.startsWith('subtask:') && asker !== ownAsker;
}

/** The lines the run itself asks: the lines of its parts' questions, told by the stored parts, are left out. */
export function withoutPartQuestions(lines: string[], stored: StoredQuestion[], ownAsker: string): string[] {
  return lines.filter((line) => !isPartQuestion(stored.find((item) => item.question === line)?.parts, ownAsker));
}

function collapsed(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * What tells one ask apart from another of the same words: the routes of the images it shows, joined, and the event it
 * is for when it names one. A question with no `ask` has exactly the routes.
 */
export function imagesOf(parts: Pick<QuestionParts, 'attachments' | 'ask'>): string {
  const routes = (parts.attachments ?? []).map((file) => file.path ?? file.name);
  return (parts.ask ? [...routes, parts.ask] : routes).join('\n');
}

/** The answer already given to this asker's question, matched on the decide text without its whitespace; else null. */
export function answeredBefore(record: AnsweredQuestion[], asker: string, decide: string, images = ''): string | null {
  const wanted = collapsed(decide);
  const same = (item: AnsweredQuestion): boolean =>
    item.asker === asker && collapsed(item.decide) === wanted && (item.images ?? '') === images;
  return record.find(same)?.answer ?? null;
}

/**
 * One error line per asked line that this asker was answered before: it names the answer, so the agent goes on with
 * it and leaves the line out, and a step does not put it again.
 */
export function askedAgain(lines: string[], record: AnsweredQuestion[], asker: string): string[] {
  return lines.flatMap((line) => {
    const answer = answeredBefore(record, asker, line);
    return answer === null ? [] : [`${line.trim()} was answered: ${answer}; go on with it and leave it out`];
  });
}

/** The stored list, or an empty one when the body is not a list of questions. */
export function readStoredQuestions(body: string): StoredQuestion[] {
  try {
    const parsed: unknown = JSON.parse(body);
    return Array.isArray(parsed)
      ? (parsed as StoredQuestion[]).filter((item) => typeof item?.question === 'string')
      : [];
  } catch {
    return [];
  }
}

/** The record of answered questions, or an empty one when the body is not a list. */
export function readAnsweredQuestions(body: string): AnsweredQuestion[] {
  try {
    const parsed: unknown = JSON.parse(body);
    return Array.isArray(parsed)
      ? (parsed as AnsweredQuestion[]).filter(
          (item) => typeof item?.asker === 'string' && typeof item.answer === 'string',
        )
      : [];
  } catch {
    return [];
  }
}
