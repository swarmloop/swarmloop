import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { REASON } from '../../contract/reasons/reason-words';
import { NEEDS_ANSWERS } from '../../contract/states/run-state';
import { isSubtask, plannersInWords } from '../../contract/steps/subtask';
import { storedState } from '../../history/run-state';
import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { renderQuestions } from '../../steps/research/record';
import { answered, openQuestions, withoutPlannerAnswer } from '../../steps/shared/questions/answers';
import { plannerAbove, type HoldFacts, type QuestionHolds } from '../../steps/shared/questions/question-holds';
import { askPerson, type PersonAsk } from '../../steps/shared/questions/person-questions';
import {
  askedParts,
  askerOf,
  readAnsweredQuestions,
  readStoredQuestions,
} from '../../steps/shared/questions/question-parts';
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

/** The ones of the waiting escalations `pending` whose question the answers document `answersBody` gives an answer to. */
export function answeredAmong(pending: PlanChatEntry[], answersBody: string): PlanChatEntry[] {
  const given = answered(answersBody);
  return pending.filter((entry) => (given.get(escalationLine(entry)) ?? '').trim() !== '');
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
  event?: string,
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
        ...(event ? { ask: event } : {}),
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
 * keeps it waiting for the epic's planner, also when its own documents show nothing yet. A part whose question waits in
 * its epic waits as that question says (`releasePartAsked`).
 */
export async function releaseAsked(
  runs: RunRepository,
  holds: QuestionHolds | undefined,
  key: string,
  /** Whether the backlog stands above the epic, when the caller already worked it out. */
  ofBacklog?: boolean,
): Promise<void> {
  const fresh = await runs.findRun(key);
  if (fresh?.status !== 'waiting') return;
  const own = holds ? await holds.facts(fresh) : null;
  const epic = holds && isSubtask(fresh) ? await runs.findById(fresh.parentRunId as number) : null;
  const asked =
    epic && holds ? (await holds.partFacts(epic, ofBacklog)).get(askerOf(fresh, fresh.currentStep)) : undefined;
  if (asked && !own?.needsAnswers && !own?.asksPlanner) return releasePartAsked(runs, fresh, asked);
  const found = own && asked?.needsAnswers ? { ...own, needsAnswers: true } : own;
  await runs.release(fresh, { status: 'waiting', facts: releaseFacts(found, isSubtask(fresh)) });
}

function releaseFacts(found: HoldFacts | null, subtask: boolean): Partial<HoldFacts> {
  if (found && (found.needsAnswers || found.asksPlanner)) {
    return {
      needsAnswers: found.needsAnswers,
      asksPlanner: found.asksPlanner,
      ...(found.epicPlanner ? { epicPlanner: true } : {}),
      ...(found.planners ? { planners: found.planners } : {}),
    };
  }
  return subtask ? { needsAnswers: false, asksPlanner: true, epicPlanner: true } : { needsAnswers: true };
}

/**
 * Writes the wait of a part whose question waits in its epic, only when its code or the planners it names differ from
 * the wait the part has; the release keeps the time the wait began while the code stays. A wait for a host or a stop of
 * the part stays. It is called when a question of the part changes, never on a pass or a read.
 */
async function releasePartAsked(runs: RunRepository, part: RunEntity, asked: HoldFacts): Promise<void> {
  const stored = storedState(part).reason;
  const held = stored?.code;
  const code = asked.needsAnswers ? NEEDS_ANSWERS : REASON.asksPlanner;
  const own = !held || held === ERROR_CODES.SUBTASK_WAITING || held === REASON.asksPlanner || held === NEEDS_ANSWERS;
  const named = plannersInWords(stored?.message ?? '').join();
  if (
    !own ||
    (!asked.needsAnswers && !asked.asksPlanner) ||
    (held === code && (code === NEEDS_ANSWERS || named === (asked.planners ?? ['epic']).join()))
  )
    return;
  await runs.release(part, { status: 'waiting', facts: { ...asked, epicPlanner: true } });
}

/** Releases each part of an epic whose question changed, with one read of the epic's questions for all of them. */
export async function releaseAsking(
  runs: RunRepository,
  holds: QuestionHolds,
  epic: RunEntity,
  parts: RunEntity[],
): Promise<void> {
  const asked = await holds.partFacts(epic);
  for (const part of parts) {
    const facts = part.status === 'waiting' ? asked.get(askerOf(part, part.currentStep)) : undefined;
    if (facts) await releasePartAsked(runs, part, facts);
  }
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

/**
 * Holds the parts whose question the epic's pass has just asked, before the epic stores it: a new question is the epic's
 * planner's in a backlog and the person's outside one. It is worked out once for all of them, from the event of the ask.
 */
export async function releaseNewAsks(
  runs: RunRepository,
  holds: QuestionHolds,
  epic: RunEntity,
  parts: RunEntity[],
  /** Whether the backlog stands above the epic, when the caller already worked it out. */
  ofBacklog?: boolean,
): Promise<void> {
  const person = !(ofBacklog ?? (await holds.ofBacklog(epic)));
  for (const part of parts) {
    const planners = person ? {} : { planners: [plannerAbove(epic)] };
    if (part.status === 'waiting') {
      await releasePartAsked(runs, part, { needsAnswers: person, asksPlanner: !person, ...planners });
    }
  }
}
