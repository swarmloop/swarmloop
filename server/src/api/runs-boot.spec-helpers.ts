import { boot, visit } from '../testing/runs.spec-helpers';
import { checkedSections } from '../testing/result-answer';
import { RunRepository } from '../history/runs/run.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import type { VisitDraft } from '../history/visits/visit';
import { seedMigratedDatabase } from '../testing/migrated-database.spec-helpers';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { StepEventLog } from '../history/documents/step-event.log';
import { setOpenStatus } from '../history/step-status';
import { DataSource } from 'typeorm';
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
  if (stored.launched) await storeRow(app, run, step, 'running');
}

/** Sets a step's unfinished row to a word through the one status writer, as the running run does. */
export async function storeRow(
  app: Awaited<ReturnType<typeof seededBoot>>,
  run: { id: number },
  step: string,
  word: string,
): Promise<void> {
  await app.get(DataSource).transaction((manager) => setOpenStatus(manager, run.id, step, word));
}

/**
 * The visit a reviewer stores when it ends, in the run's open round: its review result for a decision, else a failed
 * visit with none. The chips and the step view read the reviewer's status from it.
 */
export async function storeReviewerVisit(
  app: Awaited<ReturnType<typeof seededBoot>>,
  key: string,
  name: string,
  decision: 'ok' | 'return' | null,
  samples: VisitDraft['samples'] = [],
): Promise<void> {
  const run = await app.get(RunRepository).findRun(key);
  const angle = name.slice('code-review-'.length);
  const result = { decision, review: 'notes', summary: ['notes'], ...checkedSections(angle) };
  await app.get(VisitRepository).finishVisit(run!, {
    ...visit(name, decision === 'return' ? 'returned' : decision ? 'done' : 'failed'),
    samples,
    documents: decision
      ? [
          { kind: `review_${angle}`, fileName: '', body: `notes\ndecision: ${decision}\n` },
          { kind: `review_${angle}_result`, fileName: '', body: `${JSON.stringify(result)}\n` },
        ]
      : [],
  });
}
