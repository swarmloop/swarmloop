import type { StepEventDraft } from '../contract/steps/step-events';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { StepEventLog } from '../history/documents/step-event.log';
import { RunRepository } from '../history/runs/run.repository';
import type { VisitDraft } from '../history/visits/visit';
import { VisitRepository } from '../history/visits/visit.repository';
import type { TestApp } from './test-app';

/** The visits of a step that a run's history gets by default. */
const ROUNDS = 3;
const MINUTE = 60_000;
const BASE = Date.parse('2026-02-01T10:00:00.000Z');

/** The time `minutes` after the history of these visits begins. */
const at = (minutes: number): string => new Date(BASE + minutes * MINUTE).toISOString();

function visit(step: string, minutes: number, preparedMs: number | null, callIds: number[]): VisitDraft {
  return {
    step,
    runtime: 'claude',
    model: callIds.length > 0 ? 'claude-opus-5-5' : null,
    mode: null,
    startedAt: at(minutes),
    finishedAt: at(minutes + 5),
    durationMs: 5 * MINUTE,
    status: 'done',
    exitCode: 0,
    killReason: null,
    tokensIn: 0,
    tokensOut: 0,
    usd: 0,
    samples: [],
    callIds,
    document: null,
    resumed: false,
    preparedMs,
  };
}

/** One finished call of a reviewer's attempt, as the agent door stores it. */
async function reviewerCall(app: TestApp, runKey: string, step: string, attemptId: string, minutes: number) {
  const calls = app.app.get(AgentCallRepository);
  const id = await calls.open({
    kind: 'call',
    startedAt: at(minutes),
    attemptId,
    chatId: `chat-${attemptId}`,
    resumed: false,
    runtime: 'claude',
    model: 'claude-opus-5-5',
    requestText: `Review ${runKey}`,
    runKey,
    step,
  });
  await calls.finish(id, {
    endKind: 'done',
    finishedAt: at(minutes + 5),
    durationMs: 5 * MINUTE,
    responseText: 'Looks fine.',
  });
  return id;
}

/**
 * Gives a run a `checks` step of three visits that each waited a minute for a slow server command, and a reviewer
 * `code-review-code` of three rounds (`rounds` of them when given; the `prefix` keeps the attempt ids of two runs apart), each with its own attempt that said something: the history whose pages must not
 * read once for each visit.
 */
export async function addLongStepHistory(
  app: TestApp,
  runKey: string,
  { rounds = ROUNDS, prefix = '' } = {},
): Promise<void> {
  const run = (await app.app.get(RunRepository).findRun(runKey))!;
  const visits = app.app.get(VisitRepository);
  const events: unknown[] = [];
  for (let round = 0; round < rounds; round++) {
    const minutes = round * 20;
    const attemptId = `${prefix}checks-${round}`;
    const stat = await visits.finishVisit(run, visit('checks', minutes + 1, 90_000, []));
    await visits.saveStat({ ...stat, attemptId });
    const common = { runId: run.id, attemptId, step: 'checks' };
    events.push(
      {
        ...common,
        kind: 'command.started',
        spanId: `slow-${round}`,
        actor: 'server',
        repo: 'demo',
        cwd: '.',
        executable: 'git',
        args: ['fetch'],
        occurredAt: at(minutes),
      },
      {
        ...common,
        kind: 'command.finished',
        spanId: `slow-${round}`,
        exitCode: 0,
        signal: null,
        durationMs: 80_000,
        occurredAt: at(minutes + 0.5),
      },
      { ...common, kind: 'attempt.started', stepKind: 'server', agent: null, occurredAt: at(minutes + 1.5) },
    );
    const reviewing = `${prefix}reviewing-${round}`;
    const call = await reviewerCall(app, runKey, 'code-review-code', reviewing, minutes + 10);
    await visits.finishVisit(run, visit('code-review-code', minutes + 10, null, [call]));
    events.push({
      runId: run.id,
      attemptId: reviewing,
      step: 'code-review-code',
      kind: 'agent.message',
      text: `Round ${round + 1} is fine.`,
      chars: 20,
      occurredAt: at(minutes + 12),
    });
  }
  await app.app.get(StepEventLog).append(events as StepEventDraft[]);
}
