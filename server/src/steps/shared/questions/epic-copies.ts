import { KeyedQueue } from '../../../core/runtime/concurrency/keyed-queue';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { latest } from '../../../history/documents/latest-document';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { RunRepository } from '../../../history/runs/run.repository';
import { research, type ResearchResult } from '../../../agent-result/definitions/plan/research';
import { plan, type PlanResult } from '../../../agent-result/definitions/plan/plan';
import { storedResult } from '../../../agent-result/stored-result';
import { ARTIFACTS } from '../../contract/artifacts';
import type { QuestionRecordEntry } from '../../contract/artifacts-questions';
import { renderQuestions } from '../../research/record';
import { answered, openQuestions } from './answers';
import { openAsks } from './part-asks';
import { OPEN_ITEM_KINDS } from './open-items';
import { readStoredQuestions, type StoredQuestion } from './question-parts';

/** Every change of the epic's copies runs here, one after another for each epic, whoever asks for it in the process. */
const queue = new KeyedQueue({ owner: 'EpicCopies', ownedByProcess: true });

/** What a part sent up with a copy: the ids of its own asks the copy stands for and who holds the copy. */
export interface SentUp {
  part: RunEntity;
  questions: string[];
  holder: 'backlog' | 'person';
}

/** A copy to put: its line, its parts, and what the part records of it. */
interface CopyPut {
  line: string;
  parts: StoredQuestion;
  sent?: SentUp;
}

/** The lines and parts of the copies a change leaves. */
interface CopyState {
  lines: string[];
  parts: StoredQuestion[];
}

/** The copies to drop: their lines, and the parts whose record loses their entries. */
interface CopyDrop {
  lines: string[];
  parts: RunEntity[];
  /** Leaves a line the epic's `answers` already answers: the pass drops it after it hands the answer down. */
  unlessAnswered?: boolean;
}

interface CopyChange {
  /** The contract with the decisions the dropped lines handed down: stored before any line is dropped. */
  contract?: string;
  put?: CopyPut[];
  drop?: CopyDrop;
}

type RecordEdit = (entries: QuestionRecordEntry[], part: RunEntity) => QuestionRecordEntry[];

const RECORD = ARTIFACTS.questionRecord;

/** The entries of a part's record; an unreadable body is none. */
export function readRecord(body: string | undefined): QuestionRecordEntry[] {
  try {
    const parsed: unknown = JSON.parse(body ?? '[]');
    return Array.isArray(parsed)
      ? (parsed as QuestionRecordEntry[]).filter((item) => typeof item?.line === 'string')
      : [];
  } catch {
    return [];
  }
}

/** Writes the record of each of the parts that `edit` changes: one read for all of them and one write for each that changed. */
async function editRecords(
  documents: DocumentRepository,
  concerned: RunEntity[],
  edit: RecordEdit,
  known?: Map<string, string>,
): Promise<void> {
  const parts = [...new Map(concerned.map((part) => [part.key, part])).values()];
  if (parts.length === 0) return;
  const bodies =
    known ??
    (await documents.latestBodyOfRuns(
      parts.map((part) => part.key),
      RECORD.kind,
    ));
  for (const part of parts) {
    const before = readRecord(bodies.get(part.key));
    const after = edit(before, part);
    if (JSON.stringify(after) !== JSON.stringify(before)) {
      await documents.putDocument(part, RECORD.kind, RECORD.format(after));
    }
  }
}

/** Applies a change to the epic's latest copies, in the order that keeps a part's copy from reading as the epic's own question. */
async function apply(
  documents: DocumentRepository,
  epic: RunEntity,
  change: CopyChange,
  known?: Map<string, string>,
): Promise<CopyState> {
  const put = change.put ?? [];
  if (change.contract !== undefined) await documents.putDocument(epic, ARTIFACTS.contract.kind, change.contract);
  const asked = change.drop ?? { lines: [], parts: [] };
  const bodies = await documents.latestBodiesOf(epic.key, [
    ARTIFACTS.subtaskQuestions.kind,
    ARTIFACTS.questionParts.kind,
    ARTIFACTS.answers.kind,
  ]);
  const given = answered(bodies.get(ARTIFACTS.answers.kind) ?? '');
  const drop = {
    ...asked,
    lines: asked.unlessAnswered ? asked.lines.filter((line) => !(given.get(line) ?? '').trim()) : asked.lines,
  };
  const before = {
    lines: openQuestions(bodies.get(ARTIFACTS.subtaskQuestions.kind) ?? '', []),
    parts: readStoredQuestions(bodies.get(ARTIFACTS.questionParts.kind) ?? ''),
  };
  const kept = before.lines.filter((line) => !drop.lines.includes(line));
  const lines = [...kept, ...put.map((item) => item.line).filter((line) => !kept.includes(line))];
  const replaced = put.map((item) => item.line);
  const parts = [
    ...before.parts.filter((item) => !drop.lines.includes(item.question) && !replaced.includes(item.question)),
    ...put.map((item) => item.parts),
  ];
  const writeParts = async () => {
    if (JSON.stringify(parts) !== JSON.stringify(before.parts)) {
      await documents.putDocument(epic, ARTIFACTS.questionParts.kind, ARTIFACTS.questionParts.format(parts));
    }
  };
  const writeLines = async () => {
    if (JSON.stringify(lines) !== JSON.stringify(before.lines)) {
      await documents.putDocument(epic, ARTIFACTS.subtaskQuestions.kind, renderQuestions(lines));
    }
  };
  // A copy is added with its parts first and dropped with its line first, so it never reads as a question of the epic.
  if (put.length > 0) {
    await writeParts();
    await writeLines();
  } else {
    await writeLines();
    await writeParts();
  }
  const sent = put.flatMap((item) => item.sent ?? []);
  const lineOf = (part: RunEntity) => put.filter((item) => item.sent?.part.key === part.key);
  await editRecords(
    documents,
    [...drop.parts, ...sent.map((item) => item.part)],
    (entries, part) => {
      const dropped = drop.parts.some((item) => item.key === part.key) ? drop.lines : [];
      const added = lineOf(part).flatMap((item) =>
        item.sent ? [{ line: item.line, questions: item.sent.questions, holder: item.sent.holder }] : [],
      );
      return [
        ...entries.filter((entry) => !dropped.includes(entry.line) && !added.some((item) => item.line === entry.line)),
        ...added,
      ];
    },
    known,
  );
  return { lines, parts };
}

/**
 * The one writer of the epic's copies of its parts' questions (`subtask_questions` and their `question_parts`) and of
 * the record each part keeps of what went up. It reads the latest documents and applies only the lines put and dropped,
 * so a line another writer added meanwhile stays. A put with `sent` writes its entry in the part's record, an empty list
 * included; a drop removes the entry and never creates a record. Returns the lines and parts that are left.
 */
export function changeCopies(documents: DocumentRepository, epic: RunEntity, change: CopyChange): Promise<CopyState> {
  return queue.run(epic.key, () => apply(documents, epic, change));
}

/** Marks the copies of these lines as passed on to the person, in the record of each of the parts. */
export function markPassed(
  documents: DocumentRepository,
  epic: RunEntity,
  lines: string[],
  parts: RunEntity[],
): Promise<void> {
  return queue.run(epic.key, () =>
    editRecords(documents, parts, (entries) =>
      entries.map((entry): QuestionRecordEntry =>
        lines.includes(entry.line) ? { ...entry, holder: 'person' } : entry,
      ),
    ),
  );
}

/** The ids of the part's asks that are still open, decided by `openAsks` from the documents the caller read. */
async function openIds(
  chat: Pick<PlanChatStore, 'read'>,
  part: RunEntity,
  documents: Parameters<typeof latest>[0],
): Promise<Set<string>> {
  const results = [storedResult<ResearchResult>(research, documents), storedResult<PlanResult>(plan, documents)];
  const reads = {
    documents: { latestBody: (_key: string, kind: string) => Promise.resolve(latest(documents, kind) ?? null) },
    stored: () => Promise.resolve(results.flatMap((result) => (result ? [result] : []))),
  };
  return new Set((await openAsks(reads, part, await chat.read(part.key))).flatMap((ask) => ask.ids));
}

/**
 * Drops each copy of the part whose listed asks are all closed at the part, with its parts and its record entry. A copy
 * that lists no ask stays: its asks are the epic's planner's. A copy the epic's `answers` already answers stays for the
 * pass, which drops it after it handed the answer down. `known` is the part's open-item documents when the caller read them.
 */
export function settleCopies(
  documents: DocumentRepository,
  chat: Pick<PlanChatStore, 'read'>,
  epic: RunEntity,
  part: RunEntity,
  known?: Parameters<typeof latest>[0],
): Promise<void> {
  return queue.run(epic.key, async () => {
    const stored = known ?? (await documents.latestDocuments([part.id], OPEN_ITEM_KINDS));
    const body = latest(stored, RECORD.kind);
    const entries = readRecord(body ?? undefined);
    const ids = entries.flatMap((entry) => entry.questions);
    if (ids.length === 0) return;
    const open = await openIds(chat, part, stored);
    const closed = entries.filter(
      (entry) => entry.questions.length > 0 && entry.questions.every((id) => !open.has(id)),
    );
    if (closed.length === 0) return;
    await apply(
      documents,
      epic,
      { drop: { lines: closed.map((entry) => entry.line), parts: [part], unlessAnswered: true } },
      new Map([[part.key, body ?? '']]),
    );
  });
}

/**
 * Settles the copies of a part's epic after a question of the part was answered or closed. A part with no record of
 * what it sent up stops after the one read of its documents.
 */
export async function settlePart(
  runs: Pick<RunRepository, 'findById'>,
  documents: DocumentRepository,
  chat: Pick<PlanChatStore, 'read'>,
  part: RunEntity,
): Promise<void> {
  if (typeof part.parentRunId !== 'number') return;
  const stored = await documents.latestDocuments([part.id], OPEN_ITEM_KINDS);
  if (!readRecord(latest(stored, RECORD.kind) ?? undefined).some((entry) => entry.questions.length > 0)) return;
  const epic = await runs.findById(part.parentRunId);
  if (epic) await settleCopies(documents, chat, epic, part, stored);
}

/** The ids of the part's own asks the copy of `line` stands for, or undefined when the part recorded no entry for it. */
export async function askedUp(
  documents: DocumentRepository,
  part: RunEntity,
  line: string,
): Promise<string[] | undefined> {
  const body = await documents.latestBody(part.key, RECORD.kind);
  return readRecord(body ?? undefined).find((entry) => entry.line === line)?.questions;
}
