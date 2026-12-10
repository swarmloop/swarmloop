import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { renderQuestions } from '../../steps/research/record';
import { answered, headedAnswer, openQuestions, renderAnswers } from '../../steps/shared/questions/answers';

/**
 * Records the top planner's answer to a question it approves, headed as the planner's decision: the question among the run's
 * questions and its answer among the answers, so the step's next visit reads it in its Answers section.
 */
export async function recordApproval(
  documents: DocumentRepository,
  run: RunEntity,
  question: string,
  answer: string,
): Promise<void> {
  const open = openQuestions((await documents.latestBody(run.key, ARTIFACTS.questions.kind)) ?? '', []);
  const given = answered((await documents.latestBody(run.key, ARTIFACTS.answers.kind)) ?? '');
  given.set(question, headedAnswer('planner', answer));
  await documents.putDocument(run, ARTIFACTS.questions.kind, renderQuestions([...new Set([...open, question])]));
  await documents.putDocument(run, ARTIFACTS.answers.kind, renderAnswers([...given.entries()]));
}
