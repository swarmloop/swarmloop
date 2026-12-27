import { mkdirSync } from 'fs';
import { agentFor } from '../config/agents/agents';
import { AppConfig } from '../config/env/env';
import { RunRepository } from '../history/runs/run.repository';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import { agentStateDir } from '../sandbox/launch/launch';
import { seedSession } from './memory-agent-steps';
import type { createFlowHarness } from './flow-harness';
import { BlockAgentRunner, type ScriptedAnswer } from './result-answer';

type Flow = Awaited<ReturnType<typeof createFlowHarness>>;

export const QUESTION = 'Which type are the ids?';
export const ANSWER = 'Ids are numbers.';
export const PASSED = 'Only the person can decide the id type.';

/** A part whose implement asks QUESTION, then goes on with what it is told; its own planner takes the turns in `plan`. */
export function ownPlannerRunner(plan: ScriptedAnswer[]): BlockAgentRunner {
  return new BlockAgentRunner({
    implement: [
      { block: { implementation: ['asked its planner'], summary: ['the ids are open'], question: QUESTION } },
      { block: { implementation: ['used the answer'], summary: ['the ids are numbers'] } },
    ],
    plan,
  });
}

/** The part planned before, so its own planner has a chat to take its question in, as `seedPlanChat` does. */
export async function seedPartPlanChat(flow: Flow, part: string): Promise<void> {
  mkdirSync(agentStateDir(flow.app.root, part, 'plan'), { recursive: true });
  const { env } = flow.app.app.get(AppConfig);
  const runtime = agentFor(env, await flow.app.app.get(RunRepository).findRun(part), 'plan').runtime;
  await seedSession(flow.app.app.get(AgentStepRepository), part, 'plan', { chatId: 'chat-1', runtime });
}
