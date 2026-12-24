import { isSubtask } from '../../../contract/steps/subtask';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { ARTIFACTS } from '../../contract/artifacts';
import { answered, readAnswerHead, renderAnswers } from './answers';
import { askerOf, readAnsweredQuestions, type AnsweredQuestion } from './question-parts';

/**
 * One answer a run got: `line` is its key in the answers document, `decide` the question's own text.
 * The answer is stored as given; the caller heads it with `headedAnswer`.
 */
export interface GivenAnswer {
  line: string;
  asker: string;
  decide: string;
  answer: string;
  at: string;
  images?: string;
}

/** The same question of the same asker over the same images. */
function sameEntry(one: AnsweredQuestion, other: AnsweredQuestion): boolean {
  return one.asker === other.asker && one.decide === other.decide && (one.images ?? '') === (other.images ?? '');
}

/**
 * Keeps the answers already in the run's `answers` document and sets each pair's line to its answer. It writes the
 * document only: an answer found in the record is given back through it, and the record keeps its entry as it is.
 * It writes nothing for no pair.
 */
export async function giveBackAnswers(
  documents: DocumentRepository,
  run: RunEntity,
  pairs: readonly (readonly [line: string, answer: string])[],
): Promise<void> {
  if (pairs.length === 0) return;
  const lines = answered((await documents.latestBody(run.key, ARTIFACTS.answers.kind)) ?? '');
  for (const [line, answer] of pairs) lines.set(line, answer);
  await documents.putDocument(run, ARTIFACTS.answers.kind, renderAnswers([...lines.entries()]));
}

/**
 * Closes the `lines` with the `reason` as their answer in the run's `answers` document, keeping the answers already given.
 * A close is not an answer: it writes no `answered_questions` entry, so a replayed run asks its questions again.
 * It writes nothing for no line.
 */
export async function closeQuestions(
  documents: DocumentRepository,
  run: RunEntity,
  lines: readonly string[],
  reason: string,
): Promise<void> {
  await giveBackAnswers(
    documents,
    run,
    lines.map((line) => [line, reason]),
  );
}

/**
 * The one writer of a run's `answers` document and `answered_questions` record: it keeps the answers already given,
 * sets each given line and replaces the record's entry of the same asker, decision and images, except a person's answer,
 * which a planner's decision on the same question leaves in the record. It writes nothing for no answer.
 */
export async function recordAnswers(
  documents: DocumentRepository,
  run: RunEntity,
  given: readonly GivenAnswer[],
): Promise<void> {
  if (given.length === 0) return;
  await giveBackAnswers(
    documents,
    run,
    given.map((one) => [one.line, one.answer]),
  );

  const entries: AnsweredQuestion[] = given.map(({ asker, decide, answer, at, images }) => ({
    asker,
    decide,
    answer,
    at,
    ...(images ? { images } : {}),
  }));
  const before = readAnsweredQuestions((await documents.latestBody(run.key, ARTIFACTS.answeredQuestions.kind)) ?? '');
  // A planner's decision on a question never replaces the answer a person gave to it: the record keeps who answered.
  const sourceOf = (item: AnsweredQuestion) => readAnswerHead(item.answer)?.source;
  const added = entries.filter(
    (entry) =>
      !(sourceOf(entry) === 'planner' && before.some((item) => sameEntry(entry, item) && sourceOf(item) === 'person')),
  );
  const kept = before.filter((item) => !added.some((entry) => sameEntry(entry, item)));
  await documents.putDocument(
    run,
    ARTIFACTS.answeredQuestions.kind,
    ARTIFACTS.answeredQuestions.format([...kept, ...added]),
  );
}

/**
 * The one reader of the record a run's asks are checked against: its own entries and, for a subtask, the parent's
 * entries of its asker. A subtask's asker does not depend on the step, so any step name gives it.
 */
export async function askRecord(
  documents: DocumentRepository,
  run: RunEntity,
  parent: RunEntity | null,
): Promise<AnsweredQuestion[]> {
  const own = readAnsweredQuestions((await documents.latestBody(run.key, ARTIFACTS.answeredQuestions.kind)) ?? '');
  if (!parent || !isSubtask(run)) return own;
  const asker = askerOf(run, 'implement');
  const above = readAnsweredQuestions((await documents.latestBody(parent.key, ARTIFACTS.answeredQuestions.kind)) ?? '');
  return [...own, ...above.filter((item) => item.asker === asker)];
}
