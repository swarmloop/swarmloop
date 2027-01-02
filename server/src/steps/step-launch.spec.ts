import { memoryAgentSteps } from '../testing/memory-agent-steps';
import type { AgentRunInput, AgentRunResult } from '../agent/run/runner';
import type { SettingsBody } from '../contract/api';
import { UserSettingRepository } from '../history/accounts/user-setting.repository';
import { storeRun } from '../testing/store-run.spec-helpers';
import { StepLaunch } from './step-launch';
import { StepKernel } from './step-kernel';
import { ResearchStep } from './research/research.step';
import { RepositoryAccess } from './shared/git-work/repository-access';
import type { BacklogRepository } from '../history/backlog/backlog.repository';
import type { ModelStepContext } from './model-step-context';
import { agentLanguageRule } from './shared/prompts/skill-prompt';
import { goldenApp } from './shared/prompts/model-golden.spec-helpers';

const noReadOnly = new RepositoryAccess({ readOnlyOfRun: async () => [] } as unknown as BacklogRepository);

const ran: AgentRunResult = {
  responseText: 'done',
  chatId: null,
  tokensIn: 0,
  tokensOut: 0,
  usd: 0,
  killReason: null,
  exitCode: 0,
  resumed: false,
  calls: 1,
  samples: [],
  durationMs: 0,
  startedAt: '',
  finishedAt: '',
};

const plan = (runtime: string, model: string): SettingsBody => ({
  agents: { main: { plan: [{ runtime, model }] } },
});

/** Research that launches twice in one visit, with `between` run in the gap, as a step with a follow-up does. */
class TwoLaunches extends ResearchStep {
  between: () => Promise<void> = async () => undefined;
  /** How many follow-ups with no brief of their own come after the first launch, instead of the one that has it. */
  bare = 0;
  /** The runtimes the launches asked a project for. */
  projected: string[] = [];

  protected override async produce(_input: never, ctx: ModelStepContext) {
    const launch = {
      mounts: [],
      freshPrompt: 'whole brief',
      briefFor: (runtime: string) => `whole brief for ${runtime}`,
    };
    await ctx.launch({ ...launch, prompt: 'first' });
    await this.between();
    for (let i = 0; i < this.bare; i += 1) {
      await ctx.launch({
        mounts: [],
        prompt: 'checks still red',
        projectFor: async (runtime) => {
          this.projected.push(runtime);
          return undefined;
        },
      });
    }
    if (this.bare === 0) await ctx.launch({ ...launch, prompt: 'follow-up' });
    return { route: { to: 'next' as const }, summary: 'ok', outputs: [] };
  }
}

interface Options {
  bare?: number;
  /** Runs while the first launch is under way. */
  during?: SettingsBody;
}

async function twoLaunches(first: SettingsBody, second: SettingsBody | null, options: Options = {}) {
  const inputs: AgentRunInput[] = [];
  let save: (body: SettingsBody) => Promise<void> = async () => undefined;
  const agent = jest.fn(async (input: AgentRunInput) => {
    inputs.push(input);
    if (options.during && inputs.length === 1) await save(options.during);
    return ran;
  });
  const golden = await goldenApp('step-launch', { agent, worktrees: ['PROJ-40/billing-api'] });
  try {
    const settings = golden.app.get(UserSettingRepository);
    await settings.save('ann', first);
    save = (body) => settings.save('ann', body);
    const run = await golden.runs.begin('PROJ-40', 'prepare');
    run.status = 'waiting';
    run.currentStep = 'research';
    run.startedBy = 'ann';
    run.agents = plan('cursor', 'old-copy').agents ?? null;
    await storeRun(golden.runs, run);
    await golden.seedDocuments.putDocument(run, 'requirements', '{"prompt":"ship the field"}\n');
    const step = new TwoLaunches(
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
    step.bare = options.bare ?? 0;
    step.between = async () => {
      if (second) await settings.save('ann', second);
    };
    await step.execute('PROJ-40');
    const [stat] = await golden.visits.listStats(run.id);
    return { inputs, stat, projected: step.projected, copy: (await golden.runs.findRun('PROJ-40'))?.agents };
  } finally {
    await golden.close();
  }
}

describe('a step launch reads the settings of its person at each launch', () => {
  it('runs the next launch of a visit on the model saved after the first, and leaves the run copy', async () => {
    const { inputs, stat, copy } = await twoLaunches(plan('cursor', 'first'), plan('cursor', 'second'));
    expect(inputs.map((input) => [input.runtime, input.model])).toEqual([
      ['cursor', 'first'],
      ['cursor', 'second'],
    ]);
    expect(inputs[1].prompt).toBe('follow-up');
    expect(stat).toMatchObject({ runtime: 'cursor', model: 'second' });
    expect(copy).toEqual(plan('cursor', 'old-copy').agents);
  });

  it('sends the whole brief when the runtime changed, as a new chat needs', async () => {
    const { inputs } = await twoLaunches(plan('cursor', 'first'), plan('claude', 'second'));
    expect(inputs[1]).toMatchObject({ runtime: 'claude', model: 'second', prompt: 'whole brief for claude' });
  });

  it('gives a follow-up with no brief of its own the visit brief when the runtime changed, and the new project after', async () => {
    const { inputs, projected } = await twoLaunches(plan('cursor', 'first'), plan('claude', 'second'), { bare: 2 });
    expect(inputs[1].prompt).toBe('whole brief for claude\n\nchecks still red');
    expect(inputs[2].prompt).toBe('checks still red');
    expect(projected).toEqual(['claude', 'claude']);
  });

  it('ends a launch that is under way on its own model when the setting changes meanwhile', async () => {
    const { inputs, stat } = await twoLaunches(plan('cursor', 'first'), null, {
      bare: 1,
      during: plan('cursor', 'later'),
    });
    expect(inputs[0].model).toBe('first');
    expect(inputs[1].model).toBe('later');
    expect(stat).toMatchObject({ model: 'later' });
  });

  it('puts the language the person saved into the instructions of each launch', async () => {
    const { inputs } = await twoLaunches({ ...plan('cursor', 'first'), language: 'uk' }, null);
    expect(inputs.map((input) => input.instructions?.startsWith(agentLanguageRule('uk')))).toEqual([true, true]);
  });

  it('stays on the same agent and the follow-up while the settings do not change', async () => {
    const { inputs } = await twoLaunches(plan('cursor', 'first'), null);
    expect(inputs.map((input) => [input.model, input.prompt])).toEqual([
      ['first', 'first'],
      ['first', 'follow-up'],
    ]);
  });

  it('names the saved model in the visit of a step that fails on its missing requirements', async () => {
    const agent = jest.fn();
    const golden = await goldenApp('step-launch-failure', { agent });
    try {
      await golden.app.get(UserSettingRepository).save('ann', plan('cursor', 'saved'));
      const run = await golden.runs.begin('PROJ-41', 'prepare');
      run.status = 'waiting';
      run.currentStep = 'research';
      run.startedBy = 'ann';
      await storeRun(golden.runs, run);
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
      await step.execute('PROJ-41');
      const [stat] = await golden.visits.listStats(run.id);
      expect(stat).toMatchObject({ status: 'failed', runtime: 'cursor', model: 'saved' });
      expect(agent).not.toHaveBeenCalled();
    } finally {
      await golden.close();
    }
  });
});

describe('a follow-up of a part after a runtime change', () => {
  it("carries the starter's state with the visit's brief, and tells it once when the launch is briefed itself", async () => {
    const prompts: string[] = [];
    const door = {
      agentSteps: memoryAgentSteps(),
      inVisit: async (_start: unknown, request: { prompt: string }) => {
        prompts.push(request.prompt);
        return { ...ran, callIds: [], output: '' };
      },
    };
    const briefing = {
      prepare: async () => ({ told: '\nSTARTER DELTA', full: '\nSTARTER STATE', record: {} }),
      remember: async () => undefined,
    };
    const settings: { current: SettingsBody } = { current: plan('cursor', 'first') };
    const runSettings = {
      of: async (run: object) => ({ person: 'ann', saved: settings.current, language: undefined, run }),
    };
    const launcher = new StepLaunch({
      name: 'plan',
      config: { env: { SWARMLOOP_ROOT: '/tmp/none' } },
      documents: { latestBody: async () => null },
      door,
      briefing,
      runSettings,
      profileOf: () => ({
        runtime: settings.current.agents?.main?.plan?.[0].runtime,
        model: 'm',
        mode: 'plan',
        tools: 'plan',
        timeLimitMs: 1,
        session: 'resume',
      }),
    } as never);
    const profile = { runtime: 'cursor', model: 'm', mode: 'plan', tools: 'plan', timeLimitMs: 1, session: 'resume' };
    const run = {
      key: 'PROJ-50',
      opened: { run: { key: 'PROJ-50' } },
      options: {},
      profile,
      asked: profile,
      preparedFor: 'cursor',
      view: { person: 'ann', saved: null, language: undefined, run: { key: 'PROJ-50' } },
      served: false,
      callIds: [],
      launched: [],
      refusal: null,
      launchError: null,
    } as never as Parameters<StepLaunch['launch']>[0];
    await launcher.launch(run, {
      prompt: 'first',
      mounts: [],
      freshPrompt: 'whole brief',
      briefing: { continued: false },
    });
    settings.current = plan('claude', 'second');
    await launcher.launch(run, { prompt: 'coverage gap', mounts: [] });
    expect(prompts[1]).toBe('whole brief\nSTARTER STATE\n\ncoverage gap');
    await launcher.launch(run, { prompt: 'again', mounts: [], briefing: { continued: true } });
    expect(prompts[2]).toBe('again\nSTARTER DELTA');
  });
});
