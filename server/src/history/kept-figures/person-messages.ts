import type { EntityManager } from 'typeorm';
import { PLAN_CHAT_KIND, readPlanChat, type PlanChatEntry } from '../../contract/backlog/plan-chat';
import { LEGACY_MACHINE } from '../../contract/people/people';
import { rows } from '../database/raw-query';
import { plannedColumn } from '../run-state';
import { addToQuarter, addToTotals, NO_SPLIT, runScope, scopesOf } from './figure-writes';

/**
 * The one rule of a person's message: the prompt of a top-level run a person started, an answer with a person's actor,
 * a person's plan chat entry that is not an answer, and a person's message to a backlog's planner. Each counts once.
 */

/** A run row as `isPersonPrompt` reads it. */
interface PromptRun {
  parentRunId: number | null;
  /** 1 for a planned run: a backlog task that has not started. */
  planned: number;
  startedBy: string | null;
}

/** Whether the prompt of a run is a person's message: a top-level run that is not planned, started by a person. */
export function isPersonPrompt(run: PromptRun): boolean {
  return run.parentRunId === null && run.planned === 0 && !!run.startedBy && run.startedBy !== LEGACY_MACHINE;
}

/** The commands that are a person's answer: the type, and an actor, which a command of the server's own lacks. `isPersonAnswer` is the same rule for a command in hand. */
const PERSON_ANSWER_SQL = `command.type = 'answer' AND command.actor IS NOT NULL`;

/** The start of the key of the plan chat entry a command wrote: `message-<command id>`. */
const MESSAGE_KEY = 'message-';

/** Whether a command is a person's answer: the same rule as `PERSON_ANSWER_SQL`, for a command in hand. */
export function isPersonAnswer(command: { type: string; actor?: string | null }): boolean {
  return command.type === 'answer' && !!command.actor;
}

/** Whether a plan chat entry is a person's own message, whatever answer it may stand for: a person's, with no kind. */
function isOwnPersonEntry(entry: Pick<PlanChatEntry, 'role' | 'kind'>): boolean {
  return entry.role === 'person' && entry.kind === undefined;
}

/** The entries of a plan chat that are a person's own messages: no answer to a question, whose key is `message-<command id>` of an answer counted. */
export function personChatEntries(planChatBody: string | null, answeredIds: Iterable<string>): { at: string }[] {
  const answered = new Set([...answeredIds].map((id) => `message-${id}`));
  return readPlanChat(planChatBody)
    .entries.filter((entry) => isOwnPersonEntry(entry) && !answered.has(entry.key))
    .map(({ at }) => ({ at }));
}

/** What a person's message belongs to: a run, or a backlog's planner. */
type MessageOwner = { runId: number } | { backlogId: number };

/**
 * Adds one person message at `at`, in the caller's transaction: to the quarter row and the scope totals of the run's
 * top-level run, or of the backlog. The writer of the message calls it once, as the one-time fill does.
 */
export async function keepPersonMessage(manager: EntityManager, at: string, owner: MessageOwner): Promise<void> {
  const figures = { personMessages: 1 };
  if ('runId' in owner) {
    const { backlogId, milestoneId, scopes } = await runScope(manager, owner.runId);
    await addToQuarter(manager, at, { ...NO_SPLIT, backlogId, milestoneId }, figures);
    await addToTotals(manager, scopes, figures);
    return;
  }
  await addToQuarter(manager, at, { ...NO_SPLIT, backlogId: owner.backlogId }, figures);
  await addToTotals(manager, scopesOf(owner.backlogId, null), figures);
}

/**
 * Adds one person message for a plan chat entry the run's chat has just appended: a person's own entry, unless its key
 * is `message-<command id>` of a person's answer, which counted itself when the command was accepted.
 */
export async function keepPlanChatEntry(manager: EntityManager, runId: number, entry: PlanChatEntry): Promise<void> {
  if (!isOwnPersonEntry(entry)) return;
  if (entry.key.startsWith(MESSAGE_KEY)) {
    const answers = await rows(
      manager,
      `SELECT 1 AS found FROM commands command WHERE command.id = :id AND ${PERSON_ANSWER_SQL}`,
      { id: entry.key.slice(MESSAGE_KEY.length) },
    );
    if (answers.length > 0) return;
  }
  await keepPersonMessage(manager, entry.at, { runId });
}

/** A person's message: when it was written, and the run or the backlog it belongs to. */
export type PersonMoment = { at: string; runId: number } | { at: string; backlogId: number };

/** A person's messages to the backlogs' planners, one moment each. */
export async function backlogMessageMoments(manager: EntityManager): Promise<PersonMoment[]> {
  const messages = await rows<{ backlogId: number; createdAt: string }>(
    manager,
    `SELECT backlog_id AS "backlogId", created_at AS "createdAt" FROM backlog_messages
       WHERE author = 'person' AND kind = 'message' ORDER BY id`,
  );
  return messages.map(({ backlogId, createdAt }) => ({ at: createdAt, backlogId }));
}

/** The messages people wrote on the runs listed (every run for 'all'), and with 'all' to every backlog's planner, one moment each. */
export async function personMoments(manager: EntityManager, runIds: number[] | 'all'): Promise<PersonMoment[]> {
  if (runIds !== 'all' && runIds.length === 0) return [];
  const scope = (column: string): string => (runIds === 'all' ? 'TRUE' : `${column} IN (:...runIds)`);
  const params = { runIds: runIds === 'all' ? [] : runIds, planChat: PLAN_CHAT_KIND };
  const runs = await rows<PromptRun & { id: number; createdAt: string }>(
    manager,
    `SELECT run.id AS id, run.parent_run_id AS "parentRunId", run.started_by AS "startedBy", run.created_at AS "createdAt",
       ${plannedColumn('run')} FROM runs run WHERE run.parent_run_id IS NULL AND ${scope('run.id')}`,
    params,
  );
  const answers = await rows<{ id: string; runId: number; createdAt: string }>(
    manager,
    `SELECT command.id AS id, command.run_id AS "runId", command.created_at AS "createdAt" FROM commands command
       WHERE ${PERSON_ANSWER_SQL} AND ${scope('command.run_id')}`,
    params,
  );
  const chats = await rows<{ runId: number; body: string }>(
    manager,
    `SELECT document.run_id AS "runId", document.body AS body FROM documents document
       WHERE document.id IN (SELECT MAX(id) FROM documents WHERE kind = :planChat AND ${scope('run_id')} GROUP BY run_id)`,
    params,
  );
  const answeredIds = answers.map(({ id }) => id);
  const moments: PersonMoment[] = [
    ...runs.filter(isPersonPrompt).map(({ id, createdAt }) => ({ at: createdAt, runId: id })),
    ...answers.map(({ runId, createdAt }) => ({ at: createdAt, runId })),
    ...chats.flatMap(({ runId, body }) => personChatEntries(body, answeredIds).map(({ at }) => ({ at, runId }))),
  ];
  return runIds === 'all' ? [...moments, ...(await backlogMessageMoments(manager))] : moments;
}
