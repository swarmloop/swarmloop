import { boot } from '../testing/runs.spec-helpers';
import { seedMigratedDatabase } from '../testing/migrated-database.spec-helpers';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { StepEventLog } from '../history/documents/step-event.log';
import type { StepEventDraft } from '../contract/steps/step-events';

type BootArguments = Parameters<typeof boot>;

/** Boots the runs test module on a database copied from the migrated template, so no migration runs per test. */
export async function seededBoot(
  root: string,
  pipeline?: BootArguments[1],
  folders?: BootArguments[2],
  env?: BootArguments[3],
) {
  await seedMigratedDatabase(root);
  return boot(root, pipeline, folders, env);
}

/** Records `count` launches of a step of a run on the booted app's database. */
export async function countLaunches(
  app: Awaited<ReturnType<typeof seededBoot>>,
  key: string,
  step: string,
  count: number,
): Promise<void> {
  const steps = app.get(AgentStepRepository);
  for (let launch = 0; launch < count; launch += 1) {
    await steps.countLaunch(key, step);
  }
}

let storedEvents = 0;

/** What a step of an attempt has stored: a call row, its launch, the end of its process and what its agent said. */
export interface StoredLaunch {
  called?: boolean;
  launched?: boolean;
  ended?: boolean;
  said?: string[];
  /** A relaunch after the end line: the process runs again in the same chat. */
  relaunched?: boolean;
}

/** Stores the events and call row that a launch of `step` leaves, under the run's attempt (or `attempt`). */
export async function storeLaunch(
  app: Awaited<ReturnType<typeof seededBoot>>,
  run: { id: number; key: string; activeAttempt: string | null },
  step: string,
  stored: StoredLaunch,
  attempt: string | null = run.activeAttempt,
): Promise<void> {
  const attemptId = attempt ?? 'attempt-stored';
  const base = {
    payloadVersion: 1 as const,
    runId: run.id,
    attemptId,
    step,
    occurredAt: new Date().toISOString(),
    parentSpanId: null,
  };
  const event = (body: object): StepEventDraft =>
    ({ ...base, eventId: `${step}-${attemptId}-${(storedEvents += 1)}`, ...body }) as StepEventDraft;
  const events: StepEventDraft[] = [];
  if (stored.launched) {
    events.push(
      event({ kind: 'agent.launched', runtime: 'claude', model: 'm', tools: 'read', chatId: null, resumed: false }),
    );
  }
  for (const text of stored.said ?? []) events.push(event({ kind: 'agent.message', text, chars: text.length }));
  if (stored.ended)
    events.push(event({ kind: 'agent.block', block: 'status', type: 'status', text: 'process exited 0' }));
  if (stored.relaunched) events.push(event({ kind: 'agent.relaunched', reason: 'continued', chatId: 'chat' }));
  await app.get(StepEventLog).append(events);
  if (stored.called) {
    await seedCall(app.get(AgentCallRepository), { runKey: run.key, attemptId, step });
  }
}
