import { ConflictException } from '@nestjs/common';
import type { PlanChatEntry, PlanChatLog } from '../../../contract/backlog/plan-chat';
import type { Clock } from '../../../core/clock';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { RunEntity } from '../../../history/entities';
import { ARTIFACTS } from '../../contract/artifacts';
import { SUBTASK_ASKING_STEPS } from '../../implement/asking/question';
import { renderQuestions } from '../../research/record';
import { asksForStarter } from '../starters/starter-asks';
import { askerOf } from './question-parts';
import { openQuestions, unanswered } from './answers';
import { answeredAmong } from './escalation-line';
import { recordAnswers } from './answer-record';

const ASKING_STEPS: string[] = ['research', 'plan', 'code-review', ...SUBTASK_ASKING_STEPS];

/** The stored results of a run that tell its question lines, as the caller reads them. */
type StoredAsks = (key: string) => Promise<{ questions: string[] }[]>;

/** What a part's open asks are read through: its documents by kind, and the results its questions were rendered from. */
interface AskReads {
  documents: Pick<DocumentRepository, 'latestBody'>;
  stored: StoredAsks;
}

/** What a part's asks are read and closed through. */
export interface AskTools extends AskReads {
  documents: DocumentRepository;
  chat: Pick<PlanChatStore, 'appendEntry' | 'markTaken'>;
  clock: Pick<Clock, 'iso'>;
}

/** One ask of a part that nobody answered: its ids, and its question text. */
export interface OpenAsk {
  /** What an answer may name it by: the key of its escalation in the chat, and its question line. */
  ids: string[];
  text: string;
  /** The chat entry of an ask that stands in the part's chat. */
  entry?: PlanChatEntry;
}

/** True when the run has asks nobody answered that it does not wait on: its planner handed them up and the task went on. */
export function handedUp(run: RunEntity, log: Pick<PlanChatLog, 'entries'>): boolean {
  const waitingOnThem = run.status === 'waiting' && SUBTASK_ASKING_STEPS.includes(run.currentStep);
  return !waitingOnThem && asksForStarter(log).length > 0;
}

/** True when the run's asks stand in its own chat: its step is one of those, or its asks were handed up. */
export function asksInChat(run: RunEntity, log: Pick<PlanChatLog, 'entries'>): boolean {
  return SUBTASK_ASKING_STEPS.includes(run.currentStep) || handedUp(run, log);
}

/** The ids an answer may name a chat ask by: its key, and its question line. */
function chatAsk(entry: PlanChatEntry): OpenAsk {
  return { ids: [entry.key, ...openQuestions(renderQuestions([entry.text]), [])], text: entry.text, entry };
}

/** The questions a part waits on, as stored and matched: the question alone. */
async function askedBody(
  documents: Pick<DocumentRepository, 'latestBody'>,
  run: RunEntity,
  log: Pick<PlanChatLog, 'entries'>,
): Promise<string> {
  if (asksInChat(run, log)) return renderQuestions(asksForStarter(log).map((ask) => ask.text));
  const asked = run.currentStep === 'code-review' ? ARTIFACTS.reviewQuestions : ARTIFACTS.questions;
  return (await documents.latestBody(run.key, asked.kind)) ?? '';
}

/** True when the run waits on its asks: they stand in its chat, or it waits at a step that asks. */
export function waitsOnAsks(run: RunEntity, log: Pick<PlanChatLog, 'entries'>): boolean {
  return asksInChat(run, log) || (run.status === 'waiting' && ASKING_STEPS.includes(run.currentStep));
}

/** True when an answer command may reach the run: it waits on its asks, or it is working, so the command records the answer or holds it. */
export function takesAnswer(run: RunEntity, log: Pick<PlanChatLog, 'entries'>): boolean {
  return run.status === 'running' || waitsOnAsks(run, log);
}

/** What `readAsks` read of the part's own documents: the body of the asked document, its kind, and the stored results. */
interface AskedDocument {
  kind: string;
  body: string;
  stored: { questions: string[] }[];
}

/** The open asks of a part, with what they were read from, so no reader of the same view reads it again. */
export interface AskRead {
  asks: OpenAsk[];
  /** Set when the asks are read from the part's documents and not from its chat. */
  document?: AskedDocument;
}

/**
 * The asks of a part that nobody answered, read from the row and the chat the caller read. The one place that says
 * which asks are open, from the part's documents and chat alone: neither its status nor its step closes an ask. A chat
 * ask whose question the person answered is closed; the answers are read only when the chat holds an ask to match.
 */
export async function readAsks(reads: AskReads, run: RunEntity, log: Pick<PlanChatLog, 'entries'>): Promise<AskRead> {
  const answers = () => reads.documents.latestBody(run.key, ARTIFACTS.answers.kind);
  if (asksInChat(run, log)) {
    const pending = asksForStarter(log);
    if (pending.length === 0) return { asks: [] };
    const given = answeredAmong(pending, (await answers()) ?? '');
    return { asks: pending.filter((entry) => !given.includes(entry)).map(chatAsk) };
  }
  const kind = (run.currentStep === 'code-review' ? ARTIFACTS.reviewQuestions : ARTIFACTS.questions).kind;
  const body = await askedBody(reads.documents, run, log);
  const stored = await reads.stored(run.key);
  const lines = unanswered(body, stored, (await answers()) ?? '');
  return { asks: lines.map((line) => ({ ids: [line], text: line })), document: { kind, body, stored } };
}

/** A part that waits on asks nobody answered, with the chat and the asks read of it. */
export interface PendingAsks {
  log: PlanChatLog;
  read: AskRead;
}

/** The asks of a part that nobody answered. */
export async function openAsks(reads: AskReads, run: RunEntity, log: Pick<PlanChatLog, 'entries'>): Promise<OpenAsk[]> {
  return (await readAsks(reads, run, log)).asks;
}

/** True when the ask is one of those the ids name. */
export function isNamed(ask: OpenAsk, ids: readonly string[]): boolean {
  return ask.ids.some((id) => ids.includes(id));
}

/**
 * Records the answer in the part's own chat and closes the asks of its step that the ids name, or every ask with no ids.
 * `between` runs once the answer entry is stored and before any ask is marked taken. The lines the answer was given for
 * leave the part's `questions`; the lines of asks it was not given for stay.
 */
export async function closeAsks(
  tools: AskTools,
  child: RunEntity,
  log: Pick<PlanChatLog, 'entries'>,
  close: { text: string; ids?: readonly string[]; between?: () => Promise<void>; read?: AskRead },
): Promise<void> {
  const { documents, chat, clock } = tools;
  const { text, ids, between, read } = close;
  const asks = asksForStarter(log);
  const chosen = ids ? asks.filter((ask) => isNamed(chatAsk(ask), ids)) : asks;
  const [ask] = chosen;
  if (ask) {
    const closed = chosen.filter((item) => item.from === ask.from);
    await chat.appendEntry(child.key, {
      key: `answer-${ask.key}`,
      role: 'planner',
      kind: 'answer',
      from: ask.from,
      text,
      at: clock.iso(),
      state: 'pending',
      // With a `between` the asks close only after it ran, so until then the entry lists none.
      closes: between ? [] : closed.map((item) => item.key),
    });
    await between?.();
    await chat.markTaken(
      child.key,
      closed.map((item) => item.key),
    );
    await recordAnswers(
      documents,
      child,
      closed.map((item) => ({
        line: item.text,
        asker: askerOf(child, ask.from ?? child.currentStep),
        decide: item.text,
        answer: text,
        at: clock.iso(),
      })),
    );
  } else {
    await between?.();
  }
  // The view the asks were read from is still the part's: nothing between wrote its questions, so it is not read again.
  const known = read?.document?.kind === ARTIFACTS.questions.kind ? read.document : undefined;
  const body = known?.body ?? (await documents.latestBody(child.key, ARTIFACTS.questions.kind)) ?? '';
  if (!body.trim()) return;
  const gone = new Set([...(ids ?? []), ...chosen.flatMap((item) => chatAsk(item).ids)]);
  const kept = ids
    ? openQuestions(body, read?.document?.stored ?? (await tools.stored(child.key))).filter((line) => !gone.has(line))
    : [];
  if (renderQuestions(kept) !== body)
    await documents.putDocument(child, ARTIFACTS.questions.kind, renderQuestions(kept));
}

const CLOSED_MESSAGE = 'the questions this answer is for are already closed';

/** The refusal of a planner's answer to questions that are all closed: one plain message, so a replayed command matches it too. */
export function closedRefusal(): ConflictException {
  return new ConflictException(CLOSED_MESSAGE);
}

/** True for the refusal of `closedRefusal`, also as a replayed command keeps it: by its message. */
export function refusedAsClosed(error: unknown): boolean {
  return error instanceof ConflictException && error.message === CLOSED_MESSAGE;
}
