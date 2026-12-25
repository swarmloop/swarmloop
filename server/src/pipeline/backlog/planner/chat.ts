import { resumableChat } from '../../../agent/run/session';
import type { StoredModels } from '../../../agent/models/stored-models';
import type { Agent } from '../../../config/agents/agents';
import type { AgentStepRepository } from '../../../history/visits/agent-step.repository';
import type { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { modelContextTokens } from '../../../steps/shared/prompts/model-context';
import { plannerChatKey } from './chat-key';

/** Where the planner chat of a backlog is stored and what its renewal depends on. */
interface PlannerChatPlace {
  root: string;
  steps: AgentStepRepository;
  /** The share of a known model context past which a chat is renewed; a model with no known context renews nothing. */
  share: number;
  /** The context windows the daily refresh stored. */
  models: Pick<StoredModels, 'contextTokens'>;
  calls: Pick<AgentCallRepository, 'lastCallOfChat'>;
}

/** The chat a turn runs in, and whether it continues it; a new chat says why in `reason`. */
interface PlannerChat {
  chatKey: string;
  resume: boolean;
  reason: string | null;
}

/** Whether a turn on `agent` resumes the backlog's one planner chat or starts it anew, and why it starts anew. */
export async function plannerChatFor(place: PlannerChatPlace, backlogId: number, agent: Agent): Promise<PlannerChat> {
  const chatKey = plannerChatKey(backlogId);
  const renewed = (reason: string): PlannerChat => ({ chatKey, resume: false, reason });
  const session = await resumableChat(place.steps, place.root, chatKey, 'backlog-plan', agent.runtime);
  if (!session?.chatId) return renewed('no stored chat');
  const last = await place.calls.lastCallOfChat(session.chatId);
  if (last === null) return renewed('no stored chat');
  if (
    last.runtime !== agent.runtime ||
    last.model !== agent.model ||
    (last.effort ?? null) !== (agent.effort ?? null)
  ) {
    return renewed('agent changed');
  }
  const context = await modelContextTokens(place.models, agent.runtime, agent.model);
  if (context !== null && (last.lastPromptTokens ?? 0) >= place.share * context) {
    return renewed('chat past its size limit');
  }
  return { chatKey, resume: true, reason: null };
}
