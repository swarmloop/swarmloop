import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { renderQuestions } from '../../steps/research/record';
import { recordAnswers } from '../../steps/shared/questions/answer-record';
import { headedAnswer, openQuestions } from '../../steps/shared/questions/answers';
import { askerOf, imagesOf } from '../../steps/shared/questions/question-parts';
import type { ChainQuestion } from '../../steps/shared/subtasks/subtask-ops';

/**
 * Records a planner's answer in the run's one record of answers, under the asker of the question, so the asker is told it
 * when it asks the same line again. A question that joins several lines of a step is answered under each of its lines too.
 */
export async function recordPlannerAnswer(
  documents: DocumentRepository,
  run: RunEntity,
  question: Pick<ChainQuestion, 'text' | 'from' | 'attachments'>,
  answer: string,
  at: string,
): Promise<void> {
  const lines = question.text.split('\n').flatMap((line) => (line.trim() ? [line.trim()] : []));
  const images = imagesOf(question);
  await recordAnswers(
    documents,
    run,
    [question.text, ...(lines.length > 1 ? lines : [])].map((text) => ({
      line: text,
      asker: askerOf(run, question.from),
      decide: text,
      answer: headedAnswer('planner', answer),
      at,
      ...(images ? { images } : {}),
    })),
  );
}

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
  await recordPlannerAnswer(documents, run, question, answer, at);
}
