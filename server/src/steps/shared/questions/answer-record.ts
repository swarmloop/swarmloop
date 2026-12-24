import { isSubtask } from '../../../contract/steps/subtask';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { ARTIFACTS } from '../../contract/artifacts';
import { answered, renderAnswers } from './answers';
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
 * The one writer of a run's `answers` document and `answered_questions` record: it keeps the answers already given,
 * sets each given line and replaces the record's entry of the same asker, decision and images. It writes nothing for no answer.
 */
export async function recordAnswers(
  documents: DocumentRepository,
  run: RunEntity,
  given: readonly GivenAnswer[],
): Promise<void> {
  if (given.length === 0) return;
  const lines = answered((await documents.latestBody(run.key, ARTIFACTS.answers.kind)) ?? '');
  for (const one of given) lines.set(one.line, one.answer);
  await documents.putDocument(run, ARTIFACTS.answers.kind, renderAnswers([...lines.entries()]));

  const entries: AnsweredQuestion[] = given.map(({ asker, decide, answer, at, images }) => ({
    asker,
    decide,
    answer,
    at,
    ...(images ? { images } : {}),
  }));
  const before = readAnsweredQuestions((await documents.latestBody(run.key, ARTIFACTS.answeredQuestions.kind)) ?? '');
  const kept = before.filter((item) => !entries.some((entry) => sameEntry(entry, item)));
  await documents.putDocument(
    run,
    ARTIFACTS.answeredQuestions.kind,
    ARTIFACTS.answeredQuestions.format([...kept, ...entries]),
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
