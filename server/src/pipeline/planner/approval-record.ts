import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { renderQuestions } from '../../steps/research/record';
import { recordAnswers } from '../../steps/shared/questions/answer-record';
import { headedAnswer, openQuestions } from '../../steps/shared/questions/answers';
import { askerOf, imagesOf } from '../../steps/shared/questions/question-parts';
import type { ChainQuestion } from '../../steps/shared/subtasks/subtask-ops';

/**
 * Records the top planner's answer to a question it approves, headed as the planner's decision: the question among the run's
 * questions and its answer in the run's record of answers, so the step's next visit reads it in its Answers section.
 */
export async function recordApproval(
  documents: DocumentRepository,
  run: RunEntity,
  question: Pick<ChainQuestion, 'text' | 'from' | 'attachments'>,
  answer: string,
  at: string,
): Promise<void> {
  const open = openQuestions((await documents.latestBody(run.key, ARTIFACTS.questions.kind)) ?? '', []);
  await documents.putDocument(run, ARTIFACTS.questions.kind, renderQuestions([...new Set([...open, question.text])]));
  const images = imagesOf(question);
  await recordAnswers(documents, run, [
    {
      line: question.text,
      asker: askerOf(run, question.from),
      decide: question.text,
      answer: headedAnswer('planner', answer),
      at,
      ...(images ? { images } : {}),
    },
  ]);
}
