import type { AnswerSource } from '../../../contract/api';
import { legacyQuestions } from '../../../agent-result/legacy/research';
import { renderQuestions } from '../../research/record';
import type { AnsweredQuestion } from './question-parts';

/** A stored result that may have asked: the questions it rendered into the `questions` document. */
interface Asked {
  questions: string[];
}

/**
 * The answers of a person by question. A question may span lines: its text runs from `question: ` to the `answer: `
 * line, and the answer runs to the next `question: `.
 */
export function answered(body: string): Map<string, string> {
  const stored = new Map<string, string>();
  let question: string[] | null = null;
  let lines: string[] | null = null;
  const flush = (): void => {
    if (question) {
      stored.set(question.join('\n').trim(), (lines ?? []).join('\n').trim());
    }
    question = null;
    lines = null;
  };
  for (const line of body.split('\n')) {
    if (line.startsWith('question: ')) {
      flush();
      question = [line.slice('question: '.length)];
    } else if (question && lines === null && line.startsWith('answer: ')) {
      lines = [line.slice('answer: '.length)];
    } else if (lines) {
      lines.push(line);
    } else if (question) {
      question.push(line);
    }
  }
  flush();
  return stored;
}

const ANSWER_HEADS: Record<AnswerSource, string> = {
  planner: 'The planner decided: ',
  person: 'The person answered: ',
};

/** The answer as the run receives it: headed with who decided it, so neither the run nor the log reads one as the other. */
export function headedAnswer(source: AnswerSource, body: string): string {
  return `${ANSWER_HEADS[source]}${body}`;
}

/** The source and bare body of an answer `headedAnswer` wrote; null for an answer with no head. Only the one head is removed. */
export function readAnswerHead(stored: string): { source: AnswerSource; body: string } | null {
  for (const source of ['planner', 'person'] as const) {
    if (stored.startsWith(ANSWER_HEADS[source])) return { source, body: stored.slice(ANSWER_HEADS[source].length) };
  }
  return null;
}

/** The record without the planner's own `earlier` answer: asked again after it, the question was not settled, so it goes on to a person. */
export function withoutPlannerAnswer(record: AnsweredQuestion[], earlier?: string | null): AnsweredQuestion[] {
  if (!earlier) return record;
  return record.filter((item) => {
    const head = readAnswerHead(item.answer);
    return !(head?.source === 'planner' && head.body.trim() === earlier.trim());
  });
}

/** The `answers` document body for these `[question, answer]` pairs, one block per pair. */
export function renderAnswers(pairs: readonly (readonly [string, string])[]): string {
  return `${pairs.map(([question, answer]) => `question: ${question}\nanswer: ${answer}`).join('\n\n')}\n`;
}

/**
 * The open questions of a stored `questions` document. Research and plan both write it, so the object of a stored
 * result counts only while the stored body is what it rendered; it keeps a multi-line question whole.
 * Any other body is read as it was written.
 */
export function openQuestions(questionsBody: string, results: (Asked | null)[]): string[] {
  if (!questionsBody.trim()) return [];
  const own = results.find((result) => result && questionsBody === renderQuestions(result.questions));
  return own ? own.questions : legacyQuestions(questionsBody);
}

export function unanswered(questionsBody: string, results: (Asked | null)[], answersBody: string): string[] {
  const stored = answered(answersBody);
  return openQuestions(questionsBody, results).filter((question) => !(stored.get(question) ?? '').trim());
}
