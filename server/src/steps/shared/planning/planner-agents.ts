import { tierAgents, tierOf, type Agent, type Role, type Tier } from '../../../config/agents/agents';

type Env = Parameters<typeof tierAgents>[0];
type RunAgents = Parameters<typeof tierAgents>[1];

const ROLE_ORDER: Role[] = ['plan', 'implement', 'review'];

/** One agent as a person reads it: its runtime, its model and its level, when it has one. */
function agentText({ runtime, model, effort }: Agent): string {
  return [runtime, model, effort].filter(Boolean).join(' ');
}

/** The agents of one tier of a run as they will launch, one entry per role: `plan <runtime> <model> <level>, implement …`. */
function agentsLine(env: Env, run: RunAgents, tier: Tier): string {
  const agents = tierAgents(env, run, tier);
  return ROLE_ORDER.map((role) => `${role} ${agentText(agents[role])}`).join(', ');
}

/**
 * The section every planner prompt carries: the agents of the work's own tier, and the subtask tier when the work may
 * split. It is the only place a planner prompt gets agent text.
 */
export function plannerAgentsSection(env: Env, run: RunAgents, maySplit: boolean): { heading: string; body: string } {
  const own = `The agents that plan, build and review this work: ${agentsLine(env, run, tierOf(run))}.`;
  const parts = `If the work splits, the agents that plan, build and review each part: ${agentsLine(env, run, 'subtask')}.`;
  return { heading: 'Agents', body: maySplit ? `${own}\n${parts}` : own };
}

/** A resumed session's prompt with the `Agents` section added at its end. */
export function appendAgents(prompt: string, env: Env, run: RunAgents, maySplit: boolean): string {
  const { heading, body } = plannerAgentsSection(env, run, maySplit);
  return `${prompt}\n\n${heading}:\n${body}`;
}
