import type { SessionSlot } from '../agent/run/input';
import { sessionSlot } from '../agent/run/session';
import { sessionHome } from '../history/accounts/session-group';
import type { AgentStepRepository, StoredSession } from '../history/visits/agent-step.repository';

/** A chat a run already left: what a spec must say of it; the rest is what a finished launch stores. */
type Chat = Partial<StoredSession> & Pick<StoredSession, 'chatId' | 'runtime'>;

const stored = (chat: Chat): StoredSession => ({
  model: '',
  resumed: true,
  completed: true,
  killReason: null,
  resultName: null,
  ...chat,
});

/**
 * An in-memory AgentStepRepository for specs that do not need the database: the same five calls, the same rules.
 * `seeded` lists the chats of steps that already ran, by run key and step.
 */
export function memoryAgentSteps(seeded: { key: string; step: string; chat: Chat }[] = []): AgentStepRepository {
  const launches = new Map<string, number>();
  const sessions = new Map<string, StoredSession>();
  const at = (key: string, step: string): string => `${key}\u0000${step}`;
  for (const { key, step, chat } of seeded) sessions.set(at(key, sessionHome(step)), stored(chat));
  const steps = {
    countLaunch: (key: string, step: string) => {
      launches.set(at(key, step), (launches.get(at(key, step)) ?? 0) + 1);
      return Promise.resolve();
    },
    launchesOf: (key: string) =>
      Promise.resolve(
        new Map(
          [...launches].flatMap(([held, count]) =>
            held.startsWith(`${key}\u0000`) ? [[held.split('\u0000')[1], count]] : [],
          ),
        ),
      ),
    session: (chatKey: string, home: string) => Promise.resolve(sessions.get(at(chatKey, home)) ?? null),
    saveSession: (chatKey: string, home: string, state: StoredSession) => {
      sessions.set(at(chatKey, home), state);
      return Promise.resolve();
    },
    dropSession: (chatKey: string, home: string) => {
      sessions.delete(at(chatKey, home));
      return Promise.resolve();
    },
  };
  return steps as unknown as AgentStepRepository;
}

/** A session slot over an in-memory store, for specs that hand a launch input to the agent layer. */
export function memorySlot(runtime = 'cursor'): SessionSlot {
  return sessionSlot(memoryAgentSteps(), { runKey: 'run1', chatKey: 'run1', home: 'plan', runtime });
}

/** Stores the session a step's plan, implement or review chat left, as a run that already ran that step has. */
export function seedSession(
  steps: Pick<AgentStepRepository, 'saveSession'>,
  key: string,
  step: string,
  chat: Chat,
): Promise<void> {
  return steps.saveSession(key, sessionHome(step), stored(chat));
}
