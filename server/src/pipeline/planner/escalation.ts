import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import { isSubtask } from '../../contract/steps/subtask';
import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { renderQuestions } from '../../steps/research/record';
import { openQuestions, withoutPlannerAnswer } from '../../steps/shared/questions/answers';
import type { QuestionHolds } from '../../steps/shared/questions/question-holds';
import { askPerson, type PersonAsk } from '../../steps/shared/questions/person-questions';
import { askedParts, readAnsweredQuestions, readStoredQuestions } from '../../steps/shared/questions/question-parts';
import { replyEscalation } from '../../steps/shared/planning/reply-escalation';
import { normalizedText } from '../../steps/shared/visits/visit-input';

/**
 * The escalation of a question the door refused as the same input: the asker's own question, and apart from it the
 * planner's answer to the same question of the same step when it gave one before, so the person sees what was decided
 * already. The question alone is what a person's answer is matched on.
 */
export function refusedEscalation(
  entries: PlanChatEntry[],
  question: PlanChatEntry,
  at: string,
): { escalation: PlanChatEntry; earlierAnswer: string | null } {
  return { escalation: replyEscalation(question.text, question, at)!, earlierAnswer: earlierAnswer(entries, question) };
}

/**
 * What the next planner up reads of a part's escalation: its question, and the earlier answer of the part's planner to
 * the same question when there is one. Only for reading: what is matched and stored stays the question alone.
 */
export function readWithEarlierAnswer(entries: PlanChatEntry[], escalation: PlanChatEntry): string {
  const asked = entries.find((entry) => entry.key === escalation.key.slice('escalate-'.length));
  const answer = asked ? earlierAnswer(entries, asked) : null;
  return answer ? `${escalation.text}\n\nThe planner's earlier answer: ${answer}` : escalation.text;
}

/** The latest answer the planner gave to the same question of the same step, or null. */
function earlierAnswer(entries: PlanChatEntry[], question: PlanChatEntry): string | null {
  const words = normalizedText(question.text);
  const asked = entries.filter(
    (entry) =>
      entry.kind === 'question' &&
      entry.state === 'taken' &&
      entry.key !== question.key &&
      entry.from === question.from &&
      normalizedText(entry.text) === words,
  );
  const answers = entries.filter(
    (entry) => entry.kind === 'answer' && asked.some((item) => entry.key === `answer-${item.key}`),
  );
  return answers.sort((a, b) => a.at.localeCompare(b.at)).at(-1)?.text ?? null;
}

/** The question for the person that a planner's escalation makes: one line, built the same way to write and to match. */
export function escalationLine(escalation: PlanChatEntry): string {
  const step = (escalation.from ?? 'a step').replace(/-/g, ' ');
  const text = escalation.text.trim().replace(/\s*\n\s*/g, ' ');
  const images = escalation.attachments?.length ? ` with ${escalation.attachments.length} image(s)` : '';
  return `${step} asks${images}: ${text} (asked ${escalation.at})`;
}

/** True when the escalated question is among the run's open questions. */
export async function isAsked(
  documents: DocumentRepository,
  run: RunEntity,
  escalation: PlanChatEntry,
): Promise<boolean> {
  return (await openLines(documents, run)).includes(escalationLine(escalation));
}

/**
 * Puts the escalated question into the run's `questions` document with its parts, so the run waits for the person.
 * A question the person answered before is not put again: the stored answer is returned and nothing is written.
 * The planner's `earlier` answer, when it has one, goes next to the question as the planner's side; it is not matched on.
 */
export async function escalateToPerson(
  documents: DocumentRepository,
  run: RunEntity,
  escalation: PlanChatEntry,
  approval?: 'person' | 'planner',
  earlier?: string | null,
): Promise<PersonAsk> {
  const ask = {
    question: escalationLine(escalation),
    parts: askedParts(
      escalation.text,
      escalation.at,
      {
        asker: escalation.from,
        entry: escalation.key,
        ...(escalation.attachments ? { attachments: escalation.attachments } : {}),
        ...(approval ? { approval } : {}),
      },
      earlier ? [{ who: 'planner', text: earlier }] : [],
    ),
  };
  const held = {
    lines: await openLines(documents, run),
    parts: readStoredQuestions((await documents.latestBody(run.key, ARTIFACTS.questionParts.kind)) ?? ''),
    answered: withoutPlannerAnswer(
      readAnsweredQuestions((await documents.latestBody(run.key, ARTIFACTS.answeredQuestions.kind)) ?? ''),
      earlier,
    ),
  };
  const result = askPerson(held, ask);
  if (result.kind === 'asked' && result.lines.length !== held.lines.length) {
    await documents.putDocument(run, ARTIFACTS.questions.kind, renderQuestions(result.lines));
    await documents.putDocument(run, ARTIFACTS.questionParts.kind, ARTIFACTS.questionParts.format(result.parts));
  }
  return result;
}

/**
 * Releases the run that waits for an escalated question. The run waits for the person, except that a question of a
 * backlog's run which the backlog's planner has not passed on keeps the run waiting for the planner, and one of a part
 * keeps it waiting for the epic's planner, also when its own documents show nothing yet.
 */
export async function releaseAsked(runs: RunRepository, holds: QuestionHolds | undefined, key: string): Promise<void> {
  const fresh = await runs.findRun(key);
  if (fresh?.status !== 'waiting') return;
  const found = holds ? await holds.facts(fresh) : null;
  const known = found && (found.needsAnswers || found.asksPlanner);
  const facts = known
    ? {
        needsAnswers: found.needsAnswers,
        asksPlanner: found.asksPlanner,
        ...(found.epicPlanner ? { epicPlanner: true } : {}),
      }
    : isSubtask(fresh)
      ? { needsAnswers: false, asksPlanner: true, epicPlanner: true }
      : { needsAnswers: true };
  await runs.release(fresh, { status: 'waiting', facts });
}

/** Takes the escalated question out of the open questions once the planner read the person's answer. */
export async function closeEscalation(
  documents: DocumentRepository,
  run: RunEntity,
  escalation: PlanChatEntry,
): Promise<void> {
  const line = escalationLine(escalation);
  const open = await openLines(documents, run);
  if (!open.includes(line)) return;
  const lines = open.filter((item) => item !== line);
  const stored = readStoredQuestions((await documents.latestBody(run.key, ARTIFACTS.questionParts.kind)) ?? '');
  await documents.putDocument(run, ARTIFACTS.questions.kind, renderQuestions(lines));
  await documents.putDocument(
    run,
    ARTIFACTS.questionParts.kind,
    ARTIFACTS.questionParts.format(stored.filter((item) => item.question !== line)),
  );
}

async function openLines(documents: DocumentRepository, run: RunEntity): Promise<string[]> {
  return openQuestions((await documents.latestBody(run.key, ARTIFACTS.questions.kind)) ?? '', []);
}
