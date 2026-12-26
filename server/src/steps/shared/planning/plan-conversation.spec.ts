import { mkdirSync, mkdtempSync } from 'fs';
import type { RepositoryDocs } from '../subtasks/repository-docs';
import { memoryAgentSteps } from '../../../testing/memory-agent-steps';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import type { PlanChatLog } from '../../../contract/backlog/plan-chat';
import type { RunEntity } from '../../../history/entities';
import { sessionHome } from '../../../history/accounts/session-group';
import type { VisitDraft } from '../../../history/visits/visit';
import { agentStateDir } from '../../../sandbox/launch/launch';
import { subtaskAnswer } from '../../../agent-result/definitions/starter/subtask-answer';
import { ARTIFACTS } from '../../contract/artifacts';
import type { ModelStepContext } from '../../model-step-context';
import { withPlan } from '../../plan/record';
import { launchingDoor } from '../../../testing/agent-door.spec-helpers';
import { PlanConversation } from './plan-conversation';
import { ModelHostUnavailable, HOST_VISIT } from '../limits/model-host-unavailable';
import { ResultInvalid } from '../questions/answer-errors';
import { answerErrorsDocument } from '../questions/stored-answer-errors';
import { StartRefused } from '../agent-start/start-refused';

const answered = {
  responseText: '',
  resultValue: { answer: 'use the helper' },
  chatId: 'chat-1',
  tokensIn: 0,
  tokensOut: 0,
  usd: 0,
  killReason: null,
  exitCode: 0,
  resumed: true,
  calls: 1,
  samples: [],
  durationMs: 0,
  startedAt: '',
  finishedAt: '',
};
const OLD = ['old item - files: a.ts - proof: a.spec.ts'];
const NEW = ['new item - files: a.ts - proof: a.spec.ts'];

function setup(options: { chat?: boolean; split?: boolean; epic?: boolean; env?: Record<string, string> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'swarmloop-plan-conversation-'));
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(agentStateDir(dir, 'run-1', sessionHome('plan')), { recursive: true });
  const steps = memoryAgentSteps(
    options.chat === false
      ? []
      : [{ key: 'run-1', step: 'plan', chat: { runtime: 'claude', chatId: 'chat-1', resultName: 'plan' } }],
  );
  const run = {
    key: 'run-1',
    targetPath: dir,
    epicAt: options.epic ? '2026-01-01T00:00:00.000Z' : null,
    agentCalls: 0,
    spentUsd: 0,
  } as unknown as RunEntity;
  const launch = jest.fn().mockResolvedValue(answered);
  const finished: VisitDraft[] = [];
  const links: [string, number][] = [];
  const log: PlanChatLog = { entries: [], revisions: [] };
  const store = {
    read: async () => log,
    appendEntry: async (_key: string, entry: PlanChatLog['entries'][number]) => void log.entries.push(entry),
    appendRevision: async (_key: string, revision: PlanChatLog['revisions'][number]) =>
      void log.revisions.push(revision),
  };
  const stored: Record<string, unknown> = {
    [ARTIFACTS.requirements.kind]: withPlan('{"prompt":"x"}\n', {
      name: '',
      overview: '',
      items: OLD,
      decision: 'approve',
    }),
    [ARTIFACTS.repos.kind]: ['billing-api'],
    [ARTIFACTS.requirementList.kind]: [{ id: 'R1', text: 'one' }],
    [ARTIFACTS.requirementCoverage.kind]: [{ id: 'R1', text: 'one', items: OLD }],
  };
  const documents = {
    latestBody: async (_key: string, kind: string) => (kind === 'repos' ? 'billing-api\n' : (stored[kind] as string)),
    latestDocument: async () => null,
  };
  const conversation = new PlanConversation(
    launchingDoor(launch, links, steps),
    {
      finishVisit: async (_run: unknown, visit: VisitDraft) => {
        finished.push(visit);
        return { id: finished.length };
      },
      hasAgentVisit: async () => false,
    } as never,
    documents as never,
    new AppConfig(
      testEnv({
        SWARMLOOP_ROOT: dir,
        AGENTS_PLAN: 'claude:m-plan',
        PLAN_TIMEOUT_MS: 1234,
        SPLIT: options.split ? 'auto' : 'off',
        ...options.env,
      }),
    ),
    new FakeClock(),
    store as never,
    { of: async () => [], ofRun: async () => [] } as unknown as RepositoryDocs,
  );
  const relaunch = jest.fn();
  const ctx = {
    opened: { run, startedAt: '2026-11-17T10:00:00.000Z' },
    reread: async (artifact: { kind: string }) => stored[artifact.kind] ?? null,
    launch: relaunch,
  } as unknown as ModelStepContext;
  return { conversation, launch, links, finished, log, ctx, relaunch, run, stored };
}

describe('PlanConversation.visit', () => {
  it('launches a follow-up visit of the plan step in plan mode with the read-only plan tools and its mounts', async () => {
    const { conversation, launch, finished, run } = setup();
    const opened = { run, startedAt: '2026-11-17T10:00:00.000Z' } as never;

    const visit = await conversation.visit(opened, (received) => `asked after ${received}`, subtaskAnswer);

    expect(visit).toEqual({ value: { answer: 'use the helper' } });
    const request = launch.mock.calls[0][0];
    expect(request).toMatchObject({
      step: 'plan',
      mode: 'plan',
      tools: 'plan',
      key: 'run-1',
      timeLimitMs: 1234,
      prompt: 'asked after plan',
    });
    expect(request.result.name).toBe('subtask_answer');
    expect(request.mounts).toEqual([{ hostPath: run.targetPath, containerPath: '/work' }]);
    expect(request.instructionsFor('claude')).toContain('# Plan');
    expect(request.prompt).not.toContain('# Plan');
    expect(finished).toMatchObject([{ step: 'plan', mode: 'plan', status: 'done', exitCode: 0 }]);
  });

  it('launches with the reader under the shipped READ_ROLES, and with none when plan-answers is left out', async () => {
    const reader = { runtime: 'claude', model: 'h-claude', effort: 'low' };
    for (const [env, helpers] of [
      [{ AGENTS_READ: 'claude:h-claude:low' }, [reader]],
      [{ AGENTS_READ: 'claude:h-claude:low', READ_ROLES: 'plan,research' }, undefined],
    ] as const) {
      const { conversation, launch, run } = setup({ env });
      await conversation.visit({ run, startedAt: '' } as never, () => 'x', subtaskAnswer);
      expect(launch.mock.calls[0][0].helpers).toEqual(helpers);
    }
  });

  it('launches nothing and records no visit when the run has no plan chat', async () => {
    const { conversation, launch, finished, run } = setup({ chat: false });

    expect(await conversation.visit({ run, startedAt: '' } as never, () => 'x', subtaskAnswer)).toBeNull();
    expect(launch).not.toHaveBeenCalled();
    expect(finished).toEqual([]);
  });

  it('opens a one-off chat, not the plan chat research and plan share, when the run has none', async () => {
    const { conversation, launch, run } = setup({ chat: false });

    await conversation.visit(
      { run, startedAt: '' } as never,
      () => 'the question',
      subtaskAnswer,
      undefined,
      [],
      undefined,
      true,
    );

    const request = launch.mock.calls[0][0];
    expect(request.session).toBe('plan-turn');
    expect(request.prompt.endsWith('the question')).toBe(true);
  });

  it('resumes the plan chat the run has, in its own session', async () => {
    const { conversation, launch, run } = setup();

    await conversation.visit({ run, startedAt: '' } as never, () => 'x', subtaskAnswer, undefined, [], undefined, true);

    expect(launch.mock.calls[0][0].session).toBeUndefined();
  });

  it('records a failed visit and gives nothing when the launch fails', async () => {
    const { conversation, launch, finished, run } = setup();
    launch.mockRejectedValue(new Error('boom'));

    await expect(conversation.visit({ run, startedAt: '' } as never, () => 'x', subtaskAnswer)).resolves.toBeNull();
    expect(finished).toMatchObject([{ step: 'plan', exitCode: 1 }]);
  });

  it('stores an outage plan visit as HOST_VISIT with its cost and throws the wait', async () => {
    const { conversation, launch, finished, links, run } = setup();
    const down = new ModelHostUnavailable(
      { host: 'api.anthropic.com', detail: 'API Error: 502' },
      { ...answered, usd: 0.5, finishedAt: '2026-11-12T14:00:00.000Z' },
    );
    launch.mockRejectedValue(down);

    await expect(conversation.visit({ run, startedAt: '' } as never, () => 'x', subtaskAnswer)).rejects.toBe(down);
    expect(finished).toMatchObject([{ status: HOST_VISIT.status, killReason: HOST_VISIT.killReason, usd: 0.5 }]);
    expect(links).toEqual([['start-1', 1]]);
  });

  it('stores the answer errors and the cost of a plan visit whose answer stayed invalid', async () => {
    const { conversation, launch, finished, run } = setup();
    launch.mockRejectedValue(new ResultInvalid(['no answer'], 'out', { ...answered, usd: 0.5 }));

    await expect(conversation.visit({ run, startedAt: '' } as never, () => 'x', subtaskAnswer)).resolves.toBeNull();
    expect(finished[0]).toMatchObject({ status: 'failed', usd: 0.5 });
    expect(finished[0]?.documents).toEqual([answerErrorsDocument(['no answer'])]);
  });

  it('links the stored visit with its start, also when the launch failed after admission', async () => {
    const { conversation, launch, links, run } = setup();
    await conversation.visit({ run, startedAt: '' } as never, () => 'x', subtaskAnswer);
    launch.mockRejectedValue(new Error('boom'));
    await conversation.visit({ run, startedAt: '' } as never, () => 'x', subtaskAnswer);

    expect(links).toEqual([
      ['start-1', 1],
      ['start-2', 2],
    ]);
  });

  it('gives the refusal and records no visit when the door refuses the start', async () => {
    const { conversation, launch, finished, links, run } = setup();
    const refusal = StartRefused.sameInput({
      message: 'same input',
      question: { from: 'plan', text: 'same input' },
      startLevel: 1,
    });
    launch.mockRejectedValue(refusal);

    const visit = await conversation.visit({ run, startedAt: '' } as never, () => 'x', subtaskAnswer);

    expect(visit).toEqual({ refused: refusal });
    expect(finished).toEqual([]);
    expect(links).toEqual([]);
  });
});

describe('PlanConversation.applyReply', () => {
  it('checks the plan of a reply as a first plan: a run that may not split refuses tasks', async () => {
    const { conversation, ctx, relaunch } = setup();
    relaunch.mockResolvedValue({ resultValue: { reply: 'ok', plan: NEW, covers: [['R1', 'R2']], requirements: [] } });
    const task = {
      id: 'a',
      title: 't',
      depends: [],
      files: ['a.ts'],
      proof: 'p',
      description: 'd',
      covers: ['R1', 'R2'],
    };

    await conversation.applyReply(
      ctx,
      { reply: 'ok', requirements: ['two'], summary: [], plan: NEW, covers: [['R1']] },
      'why',
      [],
    );

    const request = relaunch.mock.calls[0][0] as {
      prompt: string;
      check: (value: unknown) => string[];
      result: unknown;
    };
    expect(
      request.check({ reply: 'x', tasks: [task], contract: [{ id: 'item-1', text: 'c', owner: 'a' }] }),
    ).not.toEqual([]);
    expect(request.check({ reply: 'x', plan: NEW })).toEqual([]);
  });

  it('gives an added requirement the next id, and asks once for a plan that does not cover it', async () => {
    const { conversation, ctx, relaunch, log } = setup();
    relaunch.mockResolvedValue({
      resultValue: {
        reply: 'Covered.',
        summary: ['s'],
        plan: [...NEW, 'two - files: b.ts - proof: b.spec.ts'],
        covers: [['R1'], ['R2']],
      },
    });

    const applied = await conversation.applyReply(
      ctx,
      { reply: 'Added.', requirements: ['two'], summary: ['s'], plan: NEW, covers: [['R1']] },
      'also two',
      [],
    );

    expect((relaunch.mock.calls[0][0] as { prompt: string }).prompt).toContain('R2 is not covered: two');
    const instructionsFor = (relaunch.mock.calls[0][0] as { instructionsFor: (runtime: string) => string })
      .instructionsFor;
    expect(instructionsFor('claude')).toContain('# Plan');
    const written = Object.fromEntries(applied.outputs.map((output) => [output.artifact.kind, output.value]));
    expect(written[ARTIFACTS.requirementList.kind]).toEqual([
      { id: 'R1', text: 'one' },
      { id: 'R2', text: 'two' },
    ]);
    expect(log.entries).toMatchObject([{ role: 'planner', text: 'Added.', version: 2 }]);
    expect(log.revisions).toMatchObject([{ version: 2, reason: 'also two', added: expect.any(Array) }]);
  });

  it('checks the rewritten plan of a reply that grows the requirements against the Mechanisms list', async () => {
    const { conversation, ctx, relaunch } = setup();
    relaunch.mockResolvedValue({
      resultValue: { reply: 'Covered.', summary: ['s'], plan: NEW, covers: [['R1'], ['R2']] },
    });

    await conversation.applyReply(
      ctx,
      { reply: 'Added.', requirements: ['two'], summary: ['s'], plan: NEW, covers: [['R1']] },
      'also two',
      [{ name: 'backlog' }],
    );

    const { check } = relaunch.mock.calls[0][0] as { check: (value: unknown) => string[] };
    const answer = { reply: 'x', summary: ['s'], plan: NEW, covers: [['R1'], ['R2']] };
    expect(check({ ...answer, mechanism: ['payments'] })).toEqual([
      expect.stringContaining('plan item 1 names "payments", which the Mechanisms section does not list'),
    ]);
    expect(check({ ...answer, mechanism: ['backlog'] })).toEqual([]);
  });

  it('keeps the stored plan for a reply without a plan or requirements, and records the reply once', async () => {
    const { conversation, ctx, log, relaunch } = setup();

    expect(await conversation.applyReply(ctx, { reply: 'It does.' }, 'a question', [])).toEqual({ outputs: [] });
    await conversation.applyReply(ctx, { reply: 'It does.' }, 'a question', []);

    expect(relaunch).not.toHaveBeenCalled();
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toMatchObject({ role: 'planner', text: 'It does.', state: 'taken' });
    expect(log.entries[0].version).toBeUndefined();
    expect(log.revisions).toEqual([]);
  });

  it('writes the plan outputs of a changed plan, with the requirements record holding the new items', async () => {
    const { conversation, ctx } = setup();

    const applied = await conversation.applyReply(
      ctx,
      { reply: 'Changed.', summary: ['why'], plan: NEW, covers: [['R1']] },
      'change it',
      [],
    );

    const written = Object.fromEntries(applied.outputs.map((output) => [output.artifact.kind, output.value]));
    expect(JSON.parse(written[ARTIFACTS.requirements.kind] as string).plan).toMatchObject({
      items: NEW,
      decision: null,
    });
    expect(written[ARTIFACTS.planResult.kind]).toMatchObject({ plan: NEW });
    expect(applied.handoff).toContain('why');
  });
});

describe('PlanConversation.applyReply for a split run whose tasks started', () => {
  const task = (id: string, status: string, depends: string[] = []) => ({
    id,
    title: `Task ${id}`,
    description: `Do ${id}.`,
    depends,
    files: [`${id}.ts`],
    proof: `${id}.spec.ts`,
    covers: ['R1'],
    status,
  });
  const reply = {
    reply: 'Added.',
    summary: ['d'],
    contract: [{ id: '', text: 'd uses c', owner: '' }],
    tasks: [{ ...task('d', 'pending', ['c']), covers: ['R1'] }],
    keep: [],
  };

  function started(options: { split?: boolean; epic?: boolean } = { split: true }) {
    const made = setup(options);
    made.stored[ARTIFACTS.subtasks.kind] = [task('a', 'merged'), task('c', 'running', ['a'])];
    made.stored[ARTIFACTS.contract.kind] = '- store UTC';
    made.stored[ARTIFACTS.keep.kind] = [];
    made.stored[ARTIFACTS.requirements.kind] = withPlan('{"prompt":"x"}\n', {
      name: '',
      overview: '',
      items: ['Task a - files: a.ts - proof: a.spec.ts', 'Task c - files: c.ts - proof: c.spec.ts'],
      decision: 'approve',
    });
    return made;
  }

  it('appends the added tasks to the stored ones, and the revision lists only the added item', async () => {
    const { conversation, ctx, log } = started();

    const applied = await conversation.applyReply(ctx, reply, 'also d', []);

    const written = Object.fromEntries(applied.outputs.map((output) => [output.artifact.kind, output.value]));
    const tasks = written[ARTIFACTS.subtasks.kind] as { id: string; status: string }[];
    expect(tasks.map((item) => [item.id, item.status])).toEqual([
      ['a', 'merged'],
      ['c', 'running'],
      ['d', 'pending'],
    ]);
    expect(written[ARTIFACTS.contract.kind]).toBe('- store UTC\n\n- d uses c');
    expect((written[ARTIFACTS.planResult.kind] as { tasks: unknown[] }).tasks).toHaveLength(3);
    expect(log.revisions).toMatchObject([{ added: ['Task d - files: d.ts - proof: d.spec.ts'] }]);
  });

  it('accepts a reply when a stored keep line names a dropped task, and writes keep lines that name only listed tasks', async () => {
    const { conversation, ctx, stored, log } = started();
    const line = { capability: 'login works', proof: 'l.spec.ts' };
    stored[ARTIFACTS.keep.kind] = [
      { ...line, tasks: ['c', 'dropped'] },
      { capability: 'gone', proof: 'g.spec.ts', tasks: ['dropped'] },
    ];

    const applied = await conversation.applyReply(ctx, reply, 'also d', []);

    const written = Object.fromEntries(applied.outputs.map((output) => [output.artifact.kind, output.value]));
    const ids = (written[ARTIFACTS.subtasks.kind] as { id: string }[]).map((item) => item.id);
    expect(written[ARTIFACTS.keep.kind]).toEqual([{ ...line, tasks: ['c'] }]);
    expect(ids).toEqual(['a', 'c', 'd']);
    expect(log.revisions).toMatchObject([
      { version: 2, added: ['Task d - files: d.ts - proof: d.spec.ts'] },
      {
        version: 3,
        reason: 'Kept capability "gone" goes: its tasks were dropped and no task left covers their requirements',
        dropped: ['gone - proof: g.spec.ts'],
      },
    ]);
  });

  it('still appends added tasks to an epic when the server SPLIT is off', async () => {
    const { conversation, ctx } = started({ split: false, epic: true });

    const applied = await conversation.applyReply(ctx, reply, 'also d', []);

    const written = Object.fromEntries(applied.outputs.map((output) => [output.artifact.kind, output.value]));
    const tasks = written[ARTIFACTS.subtasks.kind] as { id: string }[];
    expect(tasks.map((item) => item.id)).toEqual(['a', 'c', 'd']);
  });

  it('changes nothing for a reply without tasks', async () => {
    const { conversation, ctx } = started();

    expect(await conversation.applyReply(ctx, { reply: 'It does.' }, 'a question', [])).toEqual({ outputs: [] });
  });
});
