import { Injectable, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  PLAN_CHAT_KIND,
  readPlanChat,
  type PlanChatEntry,
  type PlanChatLog,
  type PlanChatWait,
  type PlanRevision,
} from '../../contract/backlog/plan-chat';
import { KeyedQueue } from '../../core/runtime/concurrency/keyed-queue';
import { DocumentRepository } from '../documents/document.repository';
import type { RunEntity } from '../entities';
import { keepPlanChatEntry } from '../kept-figures/person-messages';
import { RunRepository } from '../runs/run.repository';

/** A planner's answer that a step did not read yet. `beforeRevision` is set when the plan was revised after the answer was given. */
export type StepAnswer = PlanChatEntry & { beforeRevision?: true };

/** The person's messages of a read chat that wait for the planner, oldest first. */
export function pendingMessages(log: Pick<PlanChatLog, 'entries'>): PlanChatEntry[] {
  return log.entries
    .filter((entry) => entry.role === 'person' && entry.state === 'pending')
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The questions of steps that wait for the planner in a read chat, oldest first. */
export function pendingQuestionsOf(log: Pick<PlanChatLog, 'entries'>): PlanChatEntry[] {
  return log.entries
    .filter((entry) => entry.kind === 'question' && entry.state === 'pending')
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The planner's answers to the questions of `step` that the step did not read yet in a read chat, oldest first. */
export function pendingAnswersOf(log: Pick<PlanChatLog, 'entries'>, step: string): PlanChatEntry[] {
  return log.entries
    .filter((entry) => entry.kind === 'answer' && entry.from === step && entry.state === 'pending')
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The questions the planner escalated that wait for the person's answer in a read chat, oldest first. */
export function pendingEscalationsOf(log: Pick<PlanChatLog, 'entries'>): PlanChatEntry[] {
  return log.entries
    .filter((entry) => entry.kind === 'escalation' && entry.state === 'pending')
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The plan chat of a run: its entries and plan revisions, written one after another per run. */
@Injectable()
export class PlanChatStore {
  private readonly queue = new KeyedQueue({ owner: 'PlanChatStore' });

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
  ) {}

  /** The queued writes end before the database closes, and a later write is refused. */
  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }

  async read(key: string): Promise<PlanChatLog> {
    return readPlanChat(await this.documents.latestBody(key, PLAN_CHAT_KIND));
  }

  /** The latest chat of each of the runs, by run key, in one read of the documents; a run with none gets the empty chat. */
  async readMany(runs: readonly Pick<RunEntity, 'id' | 'key'>[]): Promise<Map<string, PlanChatLog>> {
    const documents = await this.documents.latestDocuments(
      runs.map((run) => run.id),
      [PLAN_CHAT_KIND],
    );
    const bodies = new Map(documents.map((document) => [document.runId, document.body]));
    return new Map(runs.map((run) => [run.key, readPlanChat(bodies.get(run.id) ?? null)]));
  }

  /**
   * Adds the entry at the end. An entry with a known key is written once, and an entry it appends that is a person's own,
   * not an answer, is kept as a person message in the transaction that saves the log.
   */
  appendEntry(key: string, entry: PlanChatEntry): Promise<void> {
    let appended = false;
    return this.change(
      key,
      (log) => {
        appended = !log.entries.some((known) => known.key === entry.key);
        return appended ? { ...log, entries: [...log.entries, entry] } : log;
      },
      (run) => (appended ? (manager) => keepPlanChatEntry(manager, run.id, entry) : undefined),
    );
  }

  /** Adds the revision at the end. A version that is already there is written once. */
  appendRevision(key: string, revision: PlanRevision): Promise<void> {
    return this.change(key, (log) =>
      log.revisions.some((known) => known.version === revision.version)
        ? log
        : { ...log, revisions: [...log.revisions, revision] },
    );
  }

  /** The person's messages that wait for the planner, oldest first. */
  async pending(key: string): Promise<PlanChatEntry[]> {
    return pendingMessages(await this.read(key));
  }

  /** The questions of steps that wait for the planner, oldest first. */
  async pendingQuestions(key: string): Promise<PlanChatEntry[]> {
    return pendingQuestionsOf(await this.read(key));
  }

  /** The questions the planner escalated that wait for the person's answer, oldest first. */
  async pendingEscalations(key: string): Promise<PlanChatEntry[]> {
    return pendingEscalationsOf(await this.read(key));
  }

  /** The planner's answers to the step's questions that the step did not read yet, oldest first, each marked when the plan was revised after it. */
  async answersFor(key: string, step: string): Promise<StepAnswer[]> {
    const { entries, revisions } = await this.read(key);
    const revisionTimes = revisions.map((revision) => revision.at).sort((a, b) => a.localeCompare(b));
    const lastRevision = revisionTimes.at(-1);
    return pendingAnswersOf({ entries }, step).map((entry): StepAnswer =>
      lastRevision !== undefined && entry.at.localeCompare(lastRevision) < 0
        ? { ...entry, beforeRevision: true }
        : entry,
    );
  }

  /**
   * Marks the entries with these keys as taken, each with `closed` when a skip took it. A taken or unknown key is
   * left alone, and nothing is written for none.
   */
  markTaken(key: string, entryKeys: readonly string[], closed?: string): Promise<void> {
    return this.change(key, (log) =>
      log.entries.some((entry) => entry.state === 'pending' && entryKeys.includes(entry.key))
        ? {
            ...log,
            entries: log.entries.map((entry) => {
              if (entry.state !== 'pending' || !entryKeys.includes(entry.key)) return entry;
              const { wait: _dropped, ...taken } = entry;
              return { ...taken, state: 'taken', ...(closed === undefined ? {} : { closed }) };
            }),
          }
        : log,
    );
  }

  /**
   * Sets the wait of the pending entries with these keys, or clears it with null. A wait already there keeps its
   * `since`; a later outage replaces its message and next try. Nothing is written when nothing changes.
   */
  wait(key: string, entryKeys: readonly string[], wait: PlanChatWait | null): Promise<void> {
    const marked = (entry: PlanChatEntry): boolean => entry.state === 'pending' && entryKeys.includes(entry.key);
    const next = (entry: PlanChatEntry): PlanChatEntry => {
      if (!marked(entry)) return entry;
      if (!wait) {
        const { wait: _cleared, ...rest } = entry;
        return rest;
      }
      return { ...entry, wait: { ...wait, since: entry.wait?.since ?? wait.since } };
    };
    return this.change(key, (log) => {
      const entries = log.entries.map(next);
      return JSON.stringify(entries) === JSON.stringify(log.entries) ? log : { ...log, entries };
    });
  }

  /**
   * Runs after every earlier change of the same run, and ends before the returned promise does. `keep` gives, once the
   * edit is made, a step that runs in the transaction that saves the log, or none.
   */
  private change(
    key: string,
    edit: (log: PlanChatLog) => PlanChatLog,
    keep?: (run: RunEntity) => ((manager: EntityManager) => Promise<void>) | undefined,
  ): Promise<void> {
    return this.queue.run(key, async () => {
      const found = await this.runs.findRun(key);
      if (!found) {
        throw new NotFoundException(`${key} is missing`);
      }
      const log = edit(await this.read(key));
      await this.documents.putDocument(found, PLAN_CHAT_KIND, `${JSON.stringify(log)}\n`, '', keep?.(found));
    });
  }
}
