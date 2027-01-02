import { memoryAgentSteps } from '../testing/memory-agent-steps';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { RunStop } from '../agent/run/stop';
import { tmpdir } from 'os';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import type { AgentRunInput, AgentRunResult } from '../agent/run/runner';
import { AgentLauncher } from './shared/agent-start/agent-launcher';
import type { AgentDoor } from './shared/agent-start/agent-door';
import { StartRefused } from './shared/agent-start/start-refused';
import { REASON } from '../contract/states/run-state';
import { storedState } from '../history/run-state';
import { goldenApp } from './shared/prompts/model-golden.spec-helpers';
import { StepKernel } from './step-kernel';
import { ResearchStep } from './research/research.step';
import { RepositoryAccess } from './shared/git-work/repository-access';
import type { BacklogRepository } from '../history/backlog/backlog.repository';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { failedLaunches } from '../core/errors/pipeline-result';
import { HostUnavailable, SwarmloopError } from '../core/errors/swarmloop-error';
import { agentFailure, combineAgentResults } from './shared/agent-start/agent-result';
import { modelVisit } from './shared/prompts/model-visit';
import {
  AGENT_FOREGROUND_RULE,
  agentLanguageRule,
  readerPrompt,
  skillInstructions,
  skillMessage,
  workingDirectoryBlock,
} from './shared/prompts/skill-prompt';
import { HOST_VISIT, ModelHostUnavailable } from './shared/limits/model-host-unavailable';
import { storeRun } from '../testing/store-run.spec-helpers';
import { FAKE_MODEL_KEY } from '../testing/env.spec-helpers';

/** Research with no read-only repository, so every launch mounts its repositories as written. */
const noReadOnly = new RepositoryAccess({ readOnlyOfRun: async () => [] } as unknown as BacklogRepository);

describe('working directory block', () => {
  it('names the single scratch directory mounted at /work', () => {
    const text = workingDirectoryBlock(
      ['run-example'],
      [{ hostPath: '/tmp/run-example-missing', containerPath: '/work' }],
    );
    expect(text).toBe(
      [
        'The only working directory is /work (run-example). It has no source files.',
        'Do not look outside it. Do not open .git. Do not read the home directory, /opt, /proc, transcripts, or CLI files.',
      ].join('\n'),
    );
  });

  it('names each outside read before the stay line, with one and with several mounts', () => {
    const reads = [
      { path: '/work/brief/diff.md', what: 'the complete diff' },
      { path: '/work/brief/skills/a.md', what: 'a skill file' },
    ];
    const also =
      'Also read, and nothing else outside: /work/brief/diff.md (the complete diff), /work/brief/skills/a.md (a skill file).';
    const one = workingDirectoryBlock(['a'], [{ hostPath: '/tmp/missing-a', containerPath: '/work/a' }], reads).split(
      '\n',
    );
    expect(one[1]).toBe(also);
    expect(one[2]).toMatch(/^Do not look outside it\./);
    const two = workingDirectoryBlock(
      ['a', 'b'],
      [
        { hostPath: '/tmp/missing-a', containerPath: '/work/a' },
        { hostPath: '/tmp/missing-b', containerPath: '/work/b' },
      ],
      reads,
    ).split('\n');
    expect(two[3]).toBe(also);
    expect(two[4]).toMatch(/^Do not look outside these paths\./);
  });

  it('reports source files from the directory itself', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-work-'));
    mkdirSync(join(root, 'empty'));
    mkdirSync(join(root, 'empty', '.git'));
    mkdirSync(join(root, 'full'));
    writeFileSync(join(root, 'full', 'readme.txt'), 'hello');
    const text = workingDirectoryBlock(
      ['empty', 'full'],
      [
        { hostPath: join(root, 'empty'), containerPath: '/work/empty' },
        { hostPath: join(root, 'full'), containerPath: '/work/full' },
      ],
    );
    expect(text).toContain('- empty at /work/empty. It has no source files.');
    expect(text).toContain('- full at /work/full. It has source files.');
  });

  it('lists each mounted directory and no other path', () => {
    const text = workingDirectoryBlock(
      ['api', 'web'],
      [
        { hostPath: '/tmp/api', containerPath: '/work/api' },
        { hostPath: '/tmp/web', containerPath: '/work/web' },
      ],
    );
    expect(text).toContain('- api at /work/api');
    expect(text).toContain('- web at /work/web');
    expect(text).toContain('nowhere else');
  });

  it('puts the working directory first in the message, which holds no skill text and no rule', () => {
    const prompt = skillMessage(
      'research',
      '{"prompt":"hello"}',
      ['run-example'],
      [],
      [{ hostPath: '/tmp/run-example', containerPath: '/work' }],
    );
    const pathAt = prompt.indexOf('The only working directory is /work (run-example).');
    expect(pathAt).toBe(0);
    expect(prompt).not.toContain('Do not run tests');
    expect(prompt).not.toContain('# Research');
    expect(skillInstructions('research')).toContain('# Research');
    expect(skillInstructions('research')).toContain('Do not run tests, a service, a database, or the application.');
  });

  it('puts English first in the instructions of every agent launch and leaves its prompt alone', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-lang-'));
    const prompts: string[] = [];
    const instructions: (string | undefined)[] = [];
    await new AgentLauncher(
      {
        run: async (input: AgentRunInput) => {
          prompts.push(input.prompt);
          instructions.push(input.instructions);
          return emptyAgent();
        },
      } as never,
      new RunStop(),
      memoryAgentSteps(),
    ).launch({
      root,
      run: { agentCalls: 0, spentUsd: 0 } as never,
      key: 'k',
      step: 'plan',
      mode: 'plan',
      tools: 'write',
      runtime: 'cursor',
      model: 'm',
      timeLimitMs: 1,
      prompt: 'Зроби поле',
      workspace: root,
      mounts: [],
    });
    expect(prompts[0]).toBe('Зроби поле');
    expect(instructions[0]).toBe(`${agentLanguageRule()}\n${AGENT_FOREGROUND_RULE}`);
  });

  it("puts the role's instructions for the launch's runtime after the language and foreground lines", async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-role-'));
    const instructions: (string | undefined)[] = [];
    await new AgentLauncher(
      {
        run: async (input: AgentRunInput) => {
          instructions.push(input.instructions);
          return emptyAgent();
        },
      } as never,
      new RunStop(),
      memoryAgentSteps(),
    ).launch({
      root,
      run: { agentCalls: 0, spentUsd: 0 } as never,
      key: 'k',
      step: 'plan',
      mode: 'plan',
      tools: 'write',
      runtime: 'cursor',
      model: 'm',
      timeLimitMs: 1,
      prompt: 'the visit',
      workspace: root,
      mounts: [],
      instructionsFor: (runtime) => `the plan skill for ${runtime}`,
    });
    expect(instructions[0]).toBe(`${agentLanguageRule()}\n${AGENT_FOREGROUND_RULE}\n\nthe plan skill for cursor`);
  });

  it('passes a continue prompt through, with the instructions beside it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-continue-'));
    const prompts: string[] = [];
    const continues: (string | null | undefined)[] = [];
    const instructions: (string | undefined)[] = [];
    await new AgentLauncher(
      {
        run: async (input: AgentRunInput) => {
          prompts.push(input.prompt);
          continues.push(input.continuePrompt);
          instructions.push(input.instructions);
          return emptyAgent();
        },
      } as never,
      new RunStop(),
      memoryAgentSteps(),
    ).launch({
      root,
      run: { agentCalls: 0, spentUsd: 0 } as never,
      key: 'k',
      step: 'plan',
      mode: 'plan',
      tools: 'write',
      runtime: 'cursor',
      model: 'm',
      timeLimitMs: 1,
      prompt: 'Зроби поле',
      continuePrompt: 'Finish the checklist.',
      workspace: root,
      mounts: [],
    });
    expect(prompts[0]).toBe('Зроби поле');
    expect(instructions[0]).toBe(`${agentLanguageRule()}\n${AGENT_FOREGROUND_RULE}`);
    expect(continues[0]).toBe('Finish the checklist.');
  });
});

describe('model visit duration', () => {
  it('keeps the step wall time when the agent itself was shorter', () => {
    const started = Date.now() - 4_000;
    const visit = modelVisit({
      now: Date.now(),
      opened: {
        run: { stepStartedAt: new Date(started).toISOString() } as never,
        attemptId: 'attempt-1',
        prior: null,
        previousStep: 'research',
        previousStatus: 'waiting',
        started,
        startedAt: new Date(started).toISOString(),
        stats: [],
      },
      step: 'research',
      mode: 'agent',
      runtime: 'cursor',
      model: 'm',
      agent: { ...emptyAgent(), durationMs: 25 },
      callIds: [7, 8],
      status: 'done',
      exitCode: 0,
    });
    expect(visit.durationMs).toBeGreaterThanOrEqual(4_000);
    expect(visit.callIds).toEqual([7, 8]);
  });
});

describe('combineAgentResults', () => {
  it('stores a resumed retry once when that output already includes the earlier launch', () => {
    const earlier = '{"type":"result","usage":{"inputTokens":10,"outputTokens":4}}\nprocess killed: time\n';
    const resumed = `process started\n${earlier}{"type":"result","usage":{"inputTokens":3,"outputTokens":1}}\nprocess exited 0\n`;
    const folded = combineAgentResults([
      { ...emptyAgent(), output: earlier, killReason: 'time', exitCode: 1, tokensIn: 10, tokensOut: 4, calls: 1 },
      {
        ...emptyAgent(),
        output: resumed,
        resumed: true,
        killReason: null,
        exitCode: 0,
        tokensIn: 3,
        tokensOut: 1,
        calls: 1,
        responseText: 'summary:\n- done\n',
      },
    ]);
    const visit = modelVisit({
      now: Date.now(),
      opened: {
        run: { stepStartedAt: new Date().toISOString() } as never,
        attemptId: 'attempt-1',
        prior: null,
        previousStep: 'research',
        previousStatus: 'waiting',
        started: Date.now(),
        startedAt: new Date().toISOString(),
        stats: [],
      },
      step: 'research',
      mode: 'plan',
      runtime: 'cursor',
      model: 'm',
      agent: folded,
      status: 'done',
      exitCode: 0,
    });
    const log = folded?.output ?? '';
    expect(visit.documents?.map((document) => document.kind) ?? []).not.toContain('log');
    expect(log).toBe(`${resumed}`);
    expect(log.match(/process killed: time/g)).toHaveLength(1);
    expect(log.match(/"inputTokens":10/g)).toHaveLength(1);
    expect(folded?.tokensIn).toBe(13);
    expect(folded?.killReason).toBeNull();
  });

  it('joins launches that were not resumed', () => {
    const folded = combineAgentResults([
      { ...emptyAgent(), output: 'process killed: time\n', killReason: 'time', exitCode: 1 },
      { ...emptyAgent(), output: 'process exited 0\n' },
    ]);
    expect(folded?.output).toBe('process killed: time\n\nprocess exited 0\n');
  });

  it('keeps a fresh time kill when a later resume only has the truncated file', () => {
    const first = '{"type":"result","usage":{"inputTokens":10,"outputTokens":4}}\nprocess killed: time\n';
    const second = '{"type":"result","usage":{"inputTokens":5,"outputTokens":2}}\nprocess killed: time\n';
    const third = `process started\n${second}{"type":"result","usage":{"inputTokens":1,"outputTokens":1}}\nprocess exited 0\n`;
    const folded = combineAgentResults([
      { ...emptyAgent(), output: first, killReason: 'time', exitCode: 1, tokensIn: 10, tokensOut: 4, calls: 1 },
      { ...emptyAgent(), output: second, killReason: 'time', exitCode: 1, tokensIn: 5, tokensOut: 2, calls: 1 },
      {
        ...emptyAgent(),
        output: third,
        resumed: true,
        killReason: null,
        exitCode: 0,
        tokensIn: 1,
        tokensOut: 1,
        calls: 1,
      },
    ]);
    const log = folded?.output ?? '';
    expect(log.startsWith(first)).toBe(true);
    expect(log.match(/"inputTokens":10/g)).toHaveLength(1);
    expect(log.match(/"inputTokens":5/g)).toHaveLength(1);
    expect(log.match(/process killed: time/g)).toHaveLength(2);
  });

  it('keeps an earlier launch when a resumed run did not carry the file', () => {
    const earlier = '{"type":"result","usage":{"inputTokens":10,"outputTokens":4}}\nprocess killed: time\n';
    const alone = '{"type":"result","usage":{"inputTokens":2,"outputTokens":1}}\nprocess exited 0\n';
    const folded = combineAgentResults([
      { ...emptyAgent(), output: earlier, killReason: 'time', exitCode: 1 },
      { ...emptyAgent(), output: alone, resumed: true, exitCode: 0 },
    ]);
    expect(folded?.output).toBe(`${earlier}\n${alone}`);
    expect(folded?.output?.match(/"inputTokens":10/g)).toHaveLength(1);
  });

  it('stores one copy when a later resume already holds the earlier launches', () => {
    const first = '{"type":"result","usage":{"inputTokens":10,"outputTokens":4}}\nprocess killed: time\n';
    const secondBody = '{"type":"result","usage":{"inputTokens":5,"outputTokens":2}}\nprocess killed: time\n';
    const second = `process started\n${first}${secondBody}`;
    const third = `process started\n${first}process started\n${secondBody}{"type":"result","usage":{"inputTokens":1,"outputTokens":1}}\nprocess exited 0\n`;
    const folded = combineAgentResults([
      { ...emptyAgent(), output: first, killReason: 'time', exitCode: 1 },
      { ...emptyAgent(), output: second, resumed: true, killReason: 'time', exitCode: 1 },
      { ...emptyAgent(), output: third, resumed: true, exitCode: 0 },
    ]);
    expect(folded?.output).toBe(third);
    expect(folded?.output?.match(/"inputTokens":10/g)).toHaveLength(1);
    expect(folded?.output?.match(/"inputTokens":5/g)).toHaveLength(1);
  });
});

describe('agentFailure', () => {
  it('keeps a bare exit when the process wrote nothing', () => {
    expect(agentFailure({ ...emptyAgent(), exitCode: 1 }, 'code-review', 'agent')).toBe('code-review failed');
  });

  it('includes a short process error', () => {
    expect(
      agentFailure({ ...emptyAgent(), exitCode: 1, output: 'E2BIG: spawn docker E2BIG\n' }, 'code-review', 'agent'),
    ).toBe('code-review failed: E2BIG: spawn docker E2BIG');
  });

  it('drops a long stream', () => {
    expect(agentFailure({ ...emptyAgent(), exitCode: 1, output: 'x'.repeat(501) }, 'code-review', 'agent')).toBe(
      'code-review failed',
    );
  });

  it('fails a clean exit when a write was refused', () => {
    const output = [
      JSON.stringify({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash', message: 'needs approval' }),
      JSON.stringify({
        type: 'system',
        subtype: 'permission_denied',
        tool_name: 'Write',
        message:
          "Claude requested permissions to write to /work/swarmloop/nest/src/steps/step.ts, but you haven't granted it yet.",
      }),
    ].join('\n');
    expect(agentFailure({ ...emptyAgent(), exitCode: 0, output }, 'implement', 'agent')).toBe(
      "implement failed: Claude requested permissions to write to /work/swarmloop/nest/src/steps/step.ts, but you haven't granted it yet.",
    );
  });

  it('keeps a clean exit when only a shell command was refused', () => {
    const output = JSON.stringify({
      type: 'system',
      subtype: 'permission_denied',
      tool_name: 'Bash',
      message: 'This Bash command contains multiple operations.',
    });
    expect(agentFailure({ ...emptyAgent(), exitCode: 0, output }, 'implement', 'agent')).toBeNull();
  });
});

describe('agent step without requirements', () => {
  it.each([
    ['absent', null],
    ['blank', ''],
  ])(
    'fails the visit with the model and mode of its profile, and no exchange when requirements are %s',
    async (_name, stored) => {
      const agent = jest.fn();
      const golden = await goldenApp('agent-missing-requirements', { agent });
      try {
        const run = await golden.runs.begin('PROJ-30', 'prepare');
        run.status = 'waiting';
        run.currentStep = 'research';
        await storeRun(golden.runs, run);
        if (stored !== null) {
          await golden.seedDocuments.putDocument(run, 'requirements', stored);
        }
        const step = new ResearchStep(
          new StepKernel(
            golden.runs,
            golden.documents,
            golden.visits,
            golden.flows,
            golden.clock,
            golden.config,
            golden.stepEvents,
            golden.runSettings,
          ),
          golden.sandbox,
          golden.door,
          noReadOnly,
        );
        const result = await step.execute('PROJ-30');
        expect(result.message).toContain('requirements is missing');
        const [stat] = await golden.visits.listStats(run.id);
        expect(stat).toMatchObject({ step: 'research', status: 'failed', model: 'opus-5.5-extra-high', mode: 'plan' });
        expect(await golden.visits.listExchanges([stat.id])).toEqual([]);
        expect(agent).not.toHaveBeenCalled();
      } finally {
        await golden.close();
      }
    },
  );
});

describe('agent step failure', () => {
  it('gives the route message and the summary one error id, and logs that id once', async () => {
    const agent = jest.fn().mockRejectedValue(new Error('agent crashed'));
    const golden = await goldenApp('agent-plain-failure', { agent, worktrees: ['PROJ-31/billing-api'] });
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const run = await golden.runs.begin('PROJ-31', 'prepare');
      run.status = 'waiting';
      run.currentStep = 'research';
      await storeRun(golden.runs, run);
      await golden.seedDocuments.putDocument(run, 'requirements', '{"prompt":"ship the field"}\n');
      const step = new ResearchStep(
        new StepKernel(
          golden.runs,
          golden.documents,
          golden.visits,
          golden.flows,
          golden.clock,
          golden.config,
          golden.stepEvents,
          golden.runSettings,
        ),
        golden.sandbox,
        golden.door,
        noReadOnly,
      );
      const result = await step.execute('PROJ-31');
      const id = /\((E-[0-9a-z]{8})\)$/.exec(result.message)?.[1];
      expect(id).toMatch(/^E-[0-9a-z]{8}$/);
      expect(await golden.seedDocuments.latestBody('PROJ-31', 'error')).toContain(
        `research failed: agent crashed (${id})`,
      );
      expect((await golden.runs.findRun('PROJ-31'))?.status).toBe('failed');
      expect(logged.mock.calls.map((call) => String(call[0])).filter((line) => line.includes(id!))).toEqual([
        expect.stringMatching(new RegExp(`^${id} `)),
      ]);
    } finally {
      logged.mockRestore();
      await golden.close();
    }
  });
});

describe('agent step and its readers', () => {
  it('launches with the readers of its profile and the reader skill', async () => {
    const agent = jest.fn().mockRejectedValue(new Error('agent crashed'));
    const golden = await goldenApp('agent-readers', {
      agent,
      worktrees: ['PROJ-34/billing-api'],
      env: { ...FAKE_MODEL_KEY, AGENTS_PLAN: 'claude:claude-opus-5-5' },
    });
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const run = await golden.runs.begin('PROJ-34', 'prepare');
      run.status = 'waiting';
      run.currentStep = 'research';
      await storeRun(golden.runs, run);
      await golden.seedDocuments.putDocument(run, 'requirements', '{"prompt":"ship the field"}\n');
      const step = new ResearchStep(
        new StepKernel(
          golden.runs,
          golden.documents,
          golden.visits,
          golden.flows,
          golden.clock,
          golden.config,
          golden.stepEvents,
          golden.runSettings,
        ),
        golden.sandbox,
        golden.door,
        noReadOnly,
      );
      await step.execute('PROJ-34');
      const input = agent.mock.calls[0][0] as AgentRunInput;
      expect(input.helper).toEqual({ model: 'claude-haiku-5-5', effort: 'medium', prompt: readerPrompt() });
    } finally {
      logged.mockRestore();
      await golden.close();
    }
  });
});

describe('agent step during a passing outage', () => {
  async function waitingRun(thrown: Error): Promise<{
    stateReason: string | null;
    status: string;
    stats: { status: string; usd: number; tokensIn: number }[];
    retryAt: string;
  }> {
    const golden = await goldenApp('agent-outage', {
      agent: jest.fn().mockRejectedValue(thrown),
      worktrees: ['PROJ-32/billing-api'],
    });
    try {
      const run = await golden.runs.begin('PROJ-32', 'prepare');
      run.status = 'waiting';
      run.currentStep = 'research';
      await storeRun(golden.runs, run);
      await golden.seedDocuments.putDocument(run, 'requirements', '{"prompt":"ship the field"}\n');
      const kernel = new StepKernel(
        golden.runs,
        golden.documents,
        golden.visits,
        golden.flows,
        golden.clock,
        golden.config,
        golden.stepEvents,
        golden.runSettings,
      );
      const retryAt = new Date(golden.clock.now() + golden.config.env.RECONCILE_MS).toISOString();
      await new ResearchStep(kernel, golden.sandbox, golden.door, noReadOnly).execute('PROJ-32');
      const stored = await golden.runs.findRun('PROJ-32');
      const stats = await golden.visits.listStats(run.id);
      return {
        stateReason: stored?.stateReason ?? null,
        status: stored?.status ?? '',
        stats: stats.map((item) => ({ status: item.status, usd: item.usd, tokensIn: item.tokensIn })),
        retryAt,
      };
    } finally {
      await golden.close();
    }
  }

  it('waits with the host message and its next try when a host stays down', async () => {
    const retryAt = '2026-11-12T15:00:00.000Z';
    const ended = await waitingRun(new HostUnavailable('api.github.com', 'HTTP 503', retryAt));
    expect(ended.status).toBe('waiting');
    expect(JSON.parse(ended.stateReason ?? '{}')).toEqual({
      code: 'HOST_UNAVAILABLE',
      since: expect.any(String),
      on: 'outside',
      message: `api.github.com did not answer: HTTP 503; next try at ${retryAt}`,
      retryAt,
    });
    expect(ended.stats.map((item) => item.status)).toEqual(['waiting']);
    expect(failedLaunches([{ id: 1, step: 'research', status: ended.stats[0]?.status ?? '' }], 'research', 0)).toBe(0);
  });

  it('waits with the model host and its next try, and stores the try as HOST_VISIT', async () => {
    const result = { ...emptyAgent(), finishedAt: '2026-11-12T14:00:00.000Z' };
    const thrown = new ModelHostUnavailable({ host: 'api.anthropic.com', detail: 'API Error: 502' }, result);
    const ended = await waitingRun(thrown);
    expect(ended.status).toBe('waiting');
    expect(JSON.parse(ended.stateReason ?? '{}')).toEqual({
      code: 'HOST_UNAVAILABLE',
      since: expect.any(String),
      on: 'outside',
      message: thrown.message,
      retryAt: thrown.retryAt,
    });
    // A visit's money and tokens are the sums of the calls it holds, and this run made none.
    expect(ended.stats).toEqual([{ status: HOST_VISIT.status, usd: 0, tokensIn: 0 }]);
  });

  it('waits with DOCKER_UNAVAILABLE when docker is down, one tick ahead', async () => {
    const ended = await waitingRun(
      new SwarmloopError('docker is not running', { code: ERROR_CODES.DOCKER_UNAVAILABLE }),
    );
    expect(ended.status).toBe('waiting');
    expect(JSON.parse(ended.stateReason ?? '{}')).toEqual({
      code: 'DOCKER_UNAVAILABLE',
      since: expect.any(String),
      on: 'outside',
      message: `docker did not answer; next try at ${ended.retryAt}`,
      retryAt: ended.retryAt,
    });
    expect(ended.stats.map((item) => item.status)).toEqual(['waiting']);
  });
});

function emptyAgent(): AgentRunResult {
  return {
    responseText: '',
    chatId: null,
    tokensIn: 0,
    tokensOut: 0,
    usd: 0,
    killReason: null,
    exitCode: 0,
    resumed: false,
    calls: 0,
    samples: [],
    durationMs: 0,
    startedAt: '',
    finishedAt: '',
  };
}

describe('agent step whose start the door refused', () => {
  async function refusedRun(error: StartRefused) {
    const golden = await goldenApp('agent-refused', { worktrees: ['PROJ-33/billing-api'] });
    try {
      const run = await golden.runs.begin('PROJ-33', 'prepare');
      run.status = 'waiting';
      run.currentStep = 'research';
      await storeRun(golden.runs, run);
      await golden.seedDocuments.putDocument(run, 'requirements', '{"prompt":"ship the field"}\n');
      const kernel = new StepKernel(
        golden.runs,
        golden.documents,
        golden.visits,
        golden.flows,
        golden.clock,
        golden.config,
        golden.stepEvents,
        golden.runSettings,
      );
      const door = {
        agentSteps: memoryAgentSteps(),
        inVisit: async () => {
          throw error;
        },
      } as unknown as AgentDoor;
      await new ResearchStep(kernel, golden.sandbox, door, noReadOnly).execute('PROJ-33');
      const stored = (await golden.runs.findRun('PROJ-33'))!;
      const stats = await golden.visits.listStats(run.id);
      return { status: stored.status, reason: storedState(stored).reason, visits: stats.map((item) => item.status) };
    } finally {
      await golden.close();
    }
  }

  it('blocks the run on the limit and stores a waiting visit when the door refused for a limit', async () => {
    const ended = await refusedRun(StartRefused.limit('PROJ-33 is over the spend limit. research was not started'));
    expect(ended.status).toBe('waiting');
    expect(ended.reason?.code).toBe(ERROR_CODES.SPEND_LIMIT);
    expect(ended.visits).toEqual(['waiting']);
  });

  it('waits with the same-input reason and stores a waiting visit when the door refused the same input', async () => {
    const ended = await refusedRun(
      StartRefused.sameInput({ message: 'research already ran on this input', question: {} as never, startLevel: 0 }),
    );
    expect(ended.status).toBe('waiting');
    expect(ended.reason?.code).toBe(REASON.sameInput);
    expect(ended.visits).toEqual(['waiting']);
  });
});
