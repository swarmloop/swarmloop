import { mkdirSync } from 'fs';
import { seedSession } from '../memory-agent-steps';
import { AgentStepRepository } from '../../history/visits/agent-step.repository';
import { storeRun } from '../store-run.spec-helpers';
import { epicLoop } from '../epic-loop.spec-helpers';
import { agentFor } from '../../config/agents/agents';
import { AppConfig } from '../../config/env/env';
import type { RunEntity } from '../../history/entities';
import { sessionHome } from '../../history/accounts/session-group';
import { agentStateDir } from '../../sandbox/launch/launch';
import { RunRepository } from '../../history/runs/run.repository';
import { CommandService } from '../../pipeline/commands/command.service';
import type { createFlowHarness } from '../flow-harness';
import type { RunStateChange } from '../../history/run-state';
import { writeRunState } from '../../history/run-state';
import { PERSON_RESUME } from '../../pipeline/commands/resume-sender';
import { Reconciler } from '../../pipeline/reconciler/reconciler';
import type { RendererProbe } from '../../pipeline/reconciler/renderer-wait';
import { StartGate } from '../../pipeline/commands/start-gate';
import { AgentDoor } from '../../steps/shared/agent-start/agent-door';
import { credentialDatabase } from '../credential-database.spec-helpers';

export const MACHINE = { by: 'machine', level: null };

/** What the outside the reconciler asks of is answering: the sandbox, the disk and the person's connection. */
export interface Outside {
  docker: boolean;
  disk: boolean;
  connection: boolean;
}

/**
 * A reconciler over a real run store with the outside waits' stubs. The command store is a stub that answers a second
 * command under one key as replayed, as the real one does, so a second resume of one wait shows as a replay.
 */
export async function reconcilerWorld(renderer?: RendererProbe) {
  const fixture = await credentialDatabase();
  const accepted: unknown[][] = [];
  const keys = new Set<string>();
  const accept = async (...call: unknown[]) => {
    const key = (call[3] as { idempotencyKey: string }).idempotencyKey;
    if (keys.has(key)) return { replayed: true };
    keys.add(key);
    accepted.push(call);
    return { replayed: false };
  };
  const outside: Outside = { docker: false, disk: false, connection: false };
  const none = undefined as never;
  const door = new AgentDoor(
    none,
    fixture.runs,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
  );
  const reconciler = new Reconciler(
    fixture.runs,
    {} as never,
    { dockerAnswers: async () => outside.docker } as never,
    fixture.config,
    fixture.db.clock,
    { accept } as never,
    {} as never,
    fixture.cooldowns,
    {} as never,
    {} as never,
    { hasFreeSpace: async () => outside.disk } as never,
    {} as never,
    { statsOfRuns: async (ids: number[]) => new Map(ids.map((id) => [id, []])) } as never,
    {} as never,
    {} as never,
    new StartGate({ accept } as never, {} as never, {} as never, door),
    {} as never,
    {} as never,
    fixture.runSettings,
    { healthyAmong: async (logins: string[]) => new Set(outside.connection ? logins : []) } as never,
    fixture.credentials,
    undefined,
    undefined,
    renderer as never,
  );
  /** A run that waits as a step leaves it, with the reason and its words. */
  const waiting = async (key: string, change: RunStateChange, startedBy: string | null = null) => {
    const run = await fixture.run(key, startedBy);
    writeRunState(run, { currentStep: 'implement', ...change });
    return storeRun(fixture.runs, run);
  };
  return { ...fixture, accepted, outside, reconciler, waiting };
}

/** The task has a plan chat to talk in, as a run whose plan step ran has: the planner of the run answers a question in it. */
async function planChatOf(flow: Awaited<ReturnType<typeof createFlowHarness>>, run: RunEntity): Promise<void> {
  const key = run.key;
  const { runtime } = agentFor(flow.app.app.get(AppConfig).env, run, 'plan');
  mkdirSync(agentStateDir(flow.app.root, key, sessionHome('plan')), { recursive: true });
  await seedSession(flow.app.app.get(AgentStepRepository), key, 'plan', {
    runtime,
    chatId: 'chat-plan',
    resultName: 'plan',
  });
}

/**
 * An epic whose subtask `<key>-a` runs a scripted implement that ends every visit on the same need (on a sibling that
 * has merged), as epic-loop.spec-helpers.ts sets up for flow-loop.e2e.spec.ts: a machine start of that task is refused as the same input of its last
 * visit. The task has had its first visit when this returns.
 */
export async function loopingTask(flow: Awaited<ReturnType<typeof createFlowHarness>>, key: string) {
  const runs = flow.app.app.get(RunRepository);
  const loop = epicLoop(flow, key);
  await loop.seed();
  const visits = loop.fakeAgent();
  await flow.app.app.get(CommandService).submit('resume', loop.taskKey, { ...PERSON_RESUME });
  await loop.settle();
  await planChatOf(flow, (await runs.findRun(loop.taskKey))!);
  return { taskKey: loop.taskKey, settle: loop.settle, visits, task: () => runs.findRun(loop.taskKey) };
}
