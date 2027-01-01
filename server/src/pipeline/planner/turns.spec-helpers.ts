import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { RunRepository } from '../../history/runs/run.repository';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import type { QuestionHolds } from '../../steps/shared/questions/question-holds';
import { StartRefused } from '../../steps/shared/agent-start/start-refused';
import { noCheckedPages } from '../subtasks/port.spec-helpers';
import { PlannerTurns, type PlannerTurn } from './turns';
import type { HeldTurn } from './stops/held-turn';

export const turn = (id: string, at: string): PlannerTurn => ({ id, at, text: `text of ${id}` });

export const message = (key: string, at: string): PlanChatEntry => ({
  key,
  role: 'person',
  text: `text of ${key}`,
  at,
  state: 'pending',
});

export const question = (key: string, at: string): PlanChatEntry => ({
  key,
  role: 'planner',
  kind: 'question',
  from: 'implement',
  text: 'Keep the cursor or the page number?',
  at,
  state: 'pending',
});

/** A plan chat held in memory, and a planner that gives `reply` to the prompts it is asked. */
export function asked(
  entries: PlanChatEntry[],
  reply: unknown,
  stored: Record<string, string> = {},
  run: Partial<RunEntity> = {},
  heldTurn: Partial<HeldTurn> = {},
  holds?: Partial<QuestionHolds>,
) {
  const held = [...entries];
  const prompts: string[] = [];
  const documents = {
    latestBody: (_key: string, kind: string) => Promise.resolve(stored[kind] ?? null),
    latestDocuments: () => Promise.resolve([]),
    appendLatest: (_run: unknown, kind: string, change: (latest: string) => string) => {
      stored[kind] = change(stored[kind] ?? '');
      return Promise.resolve();
    },
    putDocument: (_run: unknown, kind: string, body: string) => {
      stored[kind] = body;
      return Promise.resolve();
    },
  } as unknown as DocumentRepository;
  const released: unknown[] = [];
  const chat = {
    pending: () => Promise.resolve(held.filter((entry) => entry.role === 'person' && entry.state === 'pending')),
    pendingQuestions: () =>
      Promise.resolve(held.filter((entry) => entry.kind === 'question' && entry.state === 'pending')),
    pendingEscalations: () =>
      Promise.resolve(held.filter((entry) => entry.kind === 'escalation' && entry.state === 'pending')),
    read: () => Promise.resolve({ entries: held, revisions: [] }),
    appendEntry: (_key: string, entry: PlanChatEntry) => {
      if (!held.some((known) => known.key === entry.key)) held.push(entry);
      return Promise.resolve();
    },
    markTaken: (_key: string, keys: string[]) => {
      for (const entry of held) if (keys.includes(entry.key)) entry.state = 'taken';
      return Promise.resolve();
    },
  } as unknown as PlanChatStore;
  const conversation = {
    isReplying: () => false,
    checkedPages: noCheckedPages,
    visit: (_opened: unknown, prompt: (received: string | null) => string) => {
      prompts.push(prompt(null));
      const refused = typeof reply === 'object' && reply !== null && 'refused' in reply;
      return Promise.resolve(reply === null ? null : refused ? reply : { value: reply });
    },
  } as unknown as PlanConversation;
  const runs = {
    findRun: () => Promise.resolve({ key: 'run-1', currentStep: 'implement', status: 'waiting', ...run }),
    release: (_run: unknown, change: unknown) => {
      released.push(change);
      return Promise.resolve();
    },
  };
  const clock = { now: () => 0, iso: () => '2026-01-01T00:01:00.000Z' };
  const turns = new PlannerTurns(
    chat,
    documents,
    conversation,
    runs as unknown as RunRepository,
    clock,
    holds as QuestionHolds | undefined,
    heldTurn as HeldTurn,
  );
  return { turns, held, prompts, stored, released, chat, documents };
}

export const sameInput = {
  refused: StartRefused.sameInput({
    message: 'Not started again: same input as visit 1; asked the planner of this run',
    question: { from: 'implement', text: 'Keep the cursor or the page number?' },
    startLevel: 1,
  }),
};
