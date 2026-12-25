import { DataSource } from 'typeorm';
import { REASON } from '../../../contract/states/run-state';
import { AgentCallRepository } from '../../agent-calls/agent-call.repository';
import { seedCall, seedPingCall } from '../../agent-calls/agent-call.spec-helpers';
import { BacklogMessageEntity, BacklogTurnEntity } from '../../backlog/planner.entities';
import { CommandEntity, DocumentEntity, LoopEventEntity, RunEntity, StepStatEntity } from '../../entities';
import { recountRuns } from '../../kept-figures/recount/run-recount';
import type { repositoryDatabase } from '../../repository.spec-helpers';

const MERGED = JSON.stringify({ merged: {} });
const CLOSED = JSON.stringify({ closed: { repo: 'web', by: 'ada', at: '2026-11-05T09:00:00.000Z' } });
const NOT_STARTED = JSON.stringify({
  code: REASON.notStarted,
  message: 'm',
  on: 'backlog',
  since: '2026-11-01T00:00:00.000Z',
});

function run(key: string, createdAt: string, extra: Partial<RunEntity> = {}): Partial<RunEntity> {
  return {
    key,
    status: 'done',
    currentStep: 'done',
    runtime: 'claude',
    codeHost: '',
    createdAt,
    updatedAt: createdAt,
    ...extra,
  };
}

function visit(
  runId: number,
  step: string,
  finishedAt: string,
  durationMs: number,
  extra: Partial<StepStatEntity> = {},
): Partial<StepStatEntity> {
  return {
    runId,
    step,
    attempt: 1,
    model: 'm',
    startedAt: finishedAt,
    finishedAt,
    durationMs,
    status: 'done',
    usd: 1,
    tokensIn: 100,
    tokensOut: 10,
    shellEdits: 1,
    ...extra,
  };
}

function loop(
  runId: number,
  counter: string,
  reason: string,
  createdAt: string,
  detail: object | null = null,
): Partial<LoopEventEntity> {
  return { runId, counter, attempt: 1, reason, createdAt, detail: detail && JSON.stringify(detail) };
}

/** The runs seeded, by what they are. */
export interface KeptFixtures {
  epic: RunEntity;
  merged: RunEntity;
  skipped: RunEntity;
  loose: RunEntity;
  closed: RunEntity;
  failed: RunEntity;
  planned: RunEntity;
  bare: RunEntity;
}

/**
 * Seeds what the fill reads: an epic of two subtasks (one merged with a reviewer wave, one skipped), a task with no
 * milestone, a closed and a failed run, a planned run, a run of no backlog, pings, two chats, returns of every kind,
 * turns with and without a milestone and the messages of people. Times lie on both sides of 18:30 UTC.
 */
export async function seedKeptFixtures(db: Awaited<ReturnType<typeof repositoryDatabase>>): Promise<KeptFixtures> {
  const data = db.app.get(DataSource);
  const log = db.app.get(AgentCallRepository);
  const runs = data.getRepository(RunEntity);
  const top = (key: string, createdAt: string, extra: Partial<RunEntity>) =>
    runs.save(run(key, createdAt, { backlogId: 1, milestoneId: 10, startedBy: 'ada', ...extra })) as Promise<RunEntity>;
  const epic = await top('epic', '2026-11-04T10:00:00.000Z', {
    mergeOutcome: MERGED,
    state: 'done',
    doneAt: '2026-11-05T18:40:00.000Z',
    endedAt: '2026-11-05T18:41:00.000Z',
  });
  const child = (key: string, extra: Partial<RunEntity>) =>
    runs.save(
      run(key, '2026-11-04T10:30:00.000Z', { parentRunId: epic.id, state: 'done', ...extra }),
    ) as Promise<RunEntity>;
  const merged = await child('merged', { mergeOutcome: MERGED, doneAt: '2026-11-05T18:20:00.000Z' });
  const skipped = await child('skipped', { mergeOutcome: null });
  const loose = await top('loose', '2026-11-05T01:00:00.000Z', {
    milestoneId: null,
    mergeOutcome: MERGED,
    state: 'done',
    doneAt: '2026-11-05T23:50:00.000Z',
    endedAt: null,
  });
  const closed = await top('closed', '2026-11-05T02:00:00.000Z', {
    backlogId: 2,
    milestoneId: 11,
    mergeOutcome: CLOSED,
    state: 'done',
    doneAt: '2026-11-06T00:10:00.000Z',
  });
  const failed = await top('failed', '2026-11-05T03:00:00.000Z', {
    backlogId: 2,
    milestoneId: 11,
    status: 'failed',
    state: 'failed',
    endedAt: '2026-11-05T18:31:00.000Z',
  });
  const planned = await top('planned', '2026-11-05T04:00:00.000Z', {
    status: 'waiting',
    state: 'waiting',
    stateReason: NOT_STARTED,
  });
  const bare = await top('bare', '2026-11-05T05:00:00.000Z', {
    backlogId: null,
    milestoneId: null,
    mergeOutcome: MERGED,
    state: 'done',
    doneAt: '2026-11-05T18:30:00.000Z',
  });

  const wave = { stepStartedAt: '2026-11-05T18:00:00.000Z' };
  await data.getRepository(StepStatEntity).save([
    visit(epic.id, 'plan', '2026-11-05T18:14:59.000Z', 60_000),
    visit(epic.id, 'implement', '2026-11-05T18:29:59.000Z', 120_000, { effort: 'high' }),
    visit(merged.id, 'implement', '2026-11-05T18:31:00.000Z', 600_000, { runtime: 'codex', model: 'n' }),
    visit(merged.id, 'code-review-quality', '2026-11-05T18:40:00.000Z', 480_000, {
      ...wave,
      startedAt: '2026-11-05T18:32:00.000Z',
    }),
    visit(merged.id, 'code-review', '2026-11-05T18:41:00.000Z', 600_000, {
      ...wave,
      startedAt: '2026-11-05T18:31:30.000Z',
      reportMs: 30_000,
    }),
    visit(merged.id, 'code-review-security', '2026-11-05T18:44:00.000Z', 700_000, {
      ...wave,
      startedAt: '2026-11-05T18:32:30.000Z',
      status: 'failed',
      killReason: 'idle',
    }),
    visit(loose.id, 'implement', '2026-11-05T23:59:00.000Z', 90_000, { shellEdits: 3 }),
    visit(failed.id, 'implement', '2026-11-06T00:05:00.000Z', 45_000),
  ]);
  await data.getRepository(LoopEventEntity).save([
    loop(merged.id, 'review', 'review_quality,review_security', '2026-11-05T18:50:00.000Z'),
    loop(merged.id, 'implement', 'required checks failed', '2026-11-05T18:51:00.000Z', {
      commands: ['lint', 'test'],
    }),
    loop(loose.id, 'checks', 'lint', '2026-11-05T18:29:00.000Z', { commands: ['lint'] }),
    loop(loose.id, 'pipeline', 'ci', '2026-11-05T19:00:00.000Z', { ciOnly: true, jobs: ['unit'] }),
    loop(failed.id, 'pipeline', 'ci', '2026-11-06T00:30:00.000Z'),
    loop(epic.id, 'merge-watch', 'waiting', '2026-11-05T19:00:00.000Z'),
    loop(epic.id, 'rebase', 'conflict', '2026-11-05T19:01:00.000Z'),
  ]);
  await seedCall(log, { runKey: 'epic', usd: 1.5, input: 100, output: 10, chatId: 'chat-a' });
  await seedCall(log, { runKey: 'merged', usd: 2.25, input: 200, cacheRead: 50, output: 20, chatId: 'chat-a' });
  await seedCall(log, { runKey: 'merged', usd: 0.5, input: 20, output: 2, chatId: 'chat-b' });
  await seedCall(log, { runKey: 'loose', usd: 3, input: 300, output: 30, chatId: 'chat-c' });
  await seedPingCall(data, log, { runKey: 'loose', usd: 0.125, input: 10, cacheRead: 5, output: 1, step: 'implement' });
  // The call writer keeps these figures as it writes; the fill is for the rows an install already had, before any writer kept them.
  await data.query('DELETE FROM figure_totals');
  await data.query('DELETE FROM chat_spend');
  await data.query('UPDATE runs SET subtasks_usd = 0, subtasks_tokens = 0');
  const turn = (key: string, extra: Partial<BacklogTurnEntity>): Partial<BacklogTurnEntity> => ({
    backlogId: 1,
    turnKey: key,
    status: 'done',
    runtime: 'claude',
    model: 'm',
    effort: 'high',
    usd: 0.75,
    tokensIn: 70,
    tokensOut: 7,
    milestoneId: null,
    finishedAt: null,
    createdAt: '2026-11-05T12:00:00.000Z',
    ...extra,
  });
  await data
    .getRepository(BacklogTurnEntity)
    .save([
      turn('of-milestone', { milestoneId: 10, finishedAt: '2026-11-05T18:35:00.000Z' }),
      turn('no-milestone-no-end', {}),
      turn('running', { milestoneId: 10, status: 'running', usd: 0.4, tokensIn: 40, tokensOut: 4 }),
      turn('waiting', { status: 'waiting', usd: 0, tokensIn: 0, tokensOut: 0 }),
    ]);
  await data.getRepository(CommandEntity).save([
    {
      id: 'answer-1',
      runId: epic.id,
      type: 'answer',
      payload: '{}',
      actor: 'ada',
      state: 'done',
      createdAt: '2026-11-05T18:20:00.000Z',
      updatedAt: '2026-11-05T18:20:00.000Z',
    },
  ]);
  const entry = (key: string, at: string) => ({ key, role: 'person', text: 't', at, state: 'taken' });
  await data.getRepository(DocumentEntity).save([
    {
      runId: epic.id,
      stepStatId: 0,
      kind: 'plan_chat',
      attempt: 1,
      path: 'p',
      createdAt: '2026-11-05T18:21:00.000Z',
      body: JSON.stringify({
        entries: [entry('message-answer-1', '2026-11-05T18:20:00.000Z'), entry('m1', '2026-11-05T18:46:00.000Z')],
        revisions: [],
      }),
    },
  ]);
  await data.getRepository(BacklogMessageEntity).save([
    {
      backlogId: 1,
      messageKey: 'a',
      author: 'person',
      kind: 'message',
      text: 't',
      createdAt: '2026-11-05T18:47:00.000Z',
    },
    {
      backlogId: 3,
      messageKey: 'b',
      author: 'person',
      kind: 'message',
      text: 't',
      createdAt: '2026-11-04T09:00:00.000Z',
    },
  ]);
  await data.transaction((manager) => recountRuns(manager, 'all'));
  return { epic, merged, skipped, loose, closed, failed, planned, bare };
}
