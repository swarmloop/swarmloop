import 'reflect-metadata';
import { isEpic } from '../contract/steps/subtask';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { join } from 'path';
import { Test, type TestingModule } from '@nestjs/testing';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { INestApplication } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PeopleService } from '../auth/people/people.service';
import { PersonalTokens } from '../auth/tokens/personal-tokens.service';
import { SESSION_COOKIE, SessionService } from '../auth/sessions/session.service';
import type { Role } from '../contract/people/people';
import { CommandHandlers } from '../api/run-commands/command-handlers';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
import { BacklogFiguresController } from '../api/backlogs/backlog-figures.controller';
import { BacklogFiguresService } from '../api/backlogs/backlog-figures.service';
import { PlannerRunCommands } from '../api/run-commands/planner-run-commands';
import { PlanChatService } from '../api/backlogs/plan-chat.service';
import { DoneLatelyController } from '../api/done-lately/done-lately.controller';
import { DoneFigures } from '../api/done-lately/done-figures';
import { DoneLatelyService } from '../api/done-lately/done-lately.service';
import { LivePush } from '../api/overview/live-push';
import { AllTimeFactsService } from '../api/overview/all-time-facts';
import { BacklogChatController } from '../api/backlogs/backlog-chat.controller';
import { BacklogsController } from '../api/backlogs/backlogs.controller';
import { StatsController } from '../api/stats/stats.controller';
import { StatsPush } from '../api/stats/push';
import { StatsReport } from '../api/stats/report';
import { OverviewController } from '../api/overview/overview.controller';
import { KeptOverview } from '../api/overview/figures/kept-overview';
import { OverviewService } from '../api/overview/overview.service';
import { BacklogFacts } from '../api/overview/scopes/backlog-facts';
import { HealthController } from '../api/system/health.controller';
import { BacklogBriefs } from '../api/backlogs/backlog-briefs';
import { BacklogLive } from '../api/backlogs/backlog-live';
import { LiveGateway } from '../api/live.gateway';
import { SubtaskClose } from '../api/run-commands/subtask-close';
import { RunAnswersService } from '../api/run-commands/run-answers.service';
import { RunCommandsService } from '../api/run-commands/run-commands.service';
import { RunSubtaskCommandsService } from '../api/run-commands/run-subtask-commands.service';
import { QuestionHolds } from '../steps/shared/questions/question-holds';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { RunListRows } from '../api/run-queries/run-list/rows';
import { RunUsageReader } from '../api/run-usage';
import { EtaSummary } from '../pipeline/eta-summary';
import { RunRebaseService } from '../api/run-commands/run-rebase.service';
import { ReadinessController } from '../api/system/readiness.controller';
import { RunsController } from '../api/runs.controller';
import { ServerController } from '../api/system/server.controller';
import { ReadinessModule } from '../readiness/readiness.module';
import { AGENT_RUNNER, type AgentRunInput } from '../agent/run/runner';
import { SwarmloopConfigModule } from '../config/config.module';
import { AppConfig, type SwarmloopEnv } from '../config/env/env';
import { Clock } from '../core/clock';
import { removeCopyRoot } from './git-fixture';
import { writeEnvOverrides } from './env.spec-helpers';
import { realStep } from './real-steps';
import { seedMigratedDatabase } from './migrated-database.spec-helpers';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { STEPS, type StepName } from '../contract/steps/steps';
import { HistoryModule } from '../history/history.module';
import { LiveModule } from '../live/live.module';
import { ProvidersModule } from '../integrations/providers.module';
import { SandboxModule } from '../sandbox/sandbox.module';
import { SandboxService } from '../sandbox/sandbox.service';
import { ResearchStep } from '../steps/research/research.step';
import { PlanStep } from '../steps/plan/plan.step';
import { PlanImproveStep } from '../steps/plan-improve/plan-improve.step';
import { ImplementStep } from '../steps/implement/implement.step';
import { ImplementImproveStep } from '../steps/implement/improve.step';
import { CodeReviewStep } from '../steps/code-review/code-review.step';
import { MergeRequestStep } from '../steps/merge-request/merge-request.step';
import { PipelineStep } from '../steps/pipeline/pipeline.step';
import { StepRegistry } from '../steps/step.registry';
import type { Step, StepSnapshot } from '../steps/step';
import { SCREEN_CAPTURE, type ScreenCapture } from '../steps/shared/screens/screen-capture';
import { FakeScreenCapture } from './fakes/fake-screen-capture';
import type { StepOptions } from '../core/errors/pipeline-result';
import { RunRepository } from '../history/runs/run.repository';
import { StepKernel } from '../steps/step-kernel';
import { PipelineModule } from '../pipeline/pipeline.module';
import { BacklogPlanner } from '../pipeline/backlog/planner/backlog-planner';
import { PipelineService } from '../pipeline/pipeline.service';
import { Reconciler } from '../pipeline/reconciler/reconciler';
import { BlockAgentRunner } from './result-answer';
import { FakeCodeHost, ScriptedFakeAgentRunner, ScriptedStep, seededStep } from './test-app-steps';

export { ScriptedFakeAgentRunner, ScriptedStep };

const ADMIN_TOKEN = 'test-admin-token';
/** The steps whose agent answers in result blocks. */
const BLOCK_STEPS = ['research', 'plan', 'plan-improve', 'implement', 'implement-improve', 'backlog-plan'];

/** A step whose agent answers in a result block: the ones above (the backlog planner's turn too), every code reviewer and the report. */
function answersInBlocks(step: string): boolean {
  return BLOCK_STEPS.includes(step) || step.startsWith('code-review-');
}

/**
 * A reviewer's process says its answer on its stream and then ends, as a real one does, so the events that the chips and
 * the recovery of a review read exist here too. Other steps' fakes leave no stream.
 */
function saidByReviewer(input: AgentRunInput, answer: unknown): void {
  const text = (answer as { responseText?: unknown } | undefined)?.responseText;
  if (!input.step.startsWith('code-review-') || typeof text !== 'string' || text === '') return;
  const said = { type: 'assistant', message: { content: [{ type: 'text', text }] } };
  input.onOutput?.(`${JSON.stringify(said)}\n`);
  input.onOutput?.('\nprocess exited 0\n');
}

type FakeSandbox = Record<string, (...args: never[]) => Promise<unknown>>;

/**
 * What stands for the agent process: it is told the step and the whole launch. A scripted step only has its launch
 * noted; a real step takes what a launch returns, and one that returns nothing is answered by `blocks`.
 */
export interface FakeAgentRunner {
  readonly steps: string[];
  run(step: string, input: FakeAgentInput): Promise<unknown>;
}

/** The launch a fake agent is told of, and the file where it may write the stream its process would print: outside data/. */
export type FakeAgentInput = AgentRunInput & { outputFile: string; root: string };

interface TestAppOptions {
  root?: string;
  runner?: FakeAgentRunner;
  /** The agent of the real research, plan, plan-improve, implement and code-review steps: it answers in result blocks. Without one it answers the defaults of `BlockAgentRunner`. */
  blocks?: BlockAgentRunner;
  /** The renderer of the app: a `FakeScreenCapture` unless a spec gives its own. */
  screenCapture?: ScreenCapture;
  /** Replaces calls of the fake sandbox, for a spec that needs a container. */
  sandbox?: FakeSandbox;
  /** Lines of the `.env` on top of the isolation lines; every other setting is the shipped default. */
  env?: Record<string, string>;
  /** No `.env` is written: the isolation values are the launch environment, and everything else is the shipped default. */
  envFile?: boolean;
  /** These steps are the real ones, besides research, plan and plan-improve, which always are. The others stay scripted. */
  realSteps?: StepName[];
  /** Defaults to 'all': every run takes the real implement steps. True limits that to split parents; false keeps them scripted. */
  realImplement?: boolean | 'all';
  /** Defaults to true: the real reviewers and report answer in result blocks. False keeps code review scripted. */
  realReview?: boolean;
  /** The merge-request and pipeline steps use a gitlab host the spec swaps for a fake. */
  realHost?: boolean;
  /** Starts the reconciler's timer. Off by default: a test drives its passes itself, one awaited pass at a time. */
  reconcilerTimer?: boolean;
  /** Defaults to true: `test-admin` is seen first, so the first admin exists. False leaves the people empty, for a spec of the first person. */
  seedAdmin?: boolean;
  /** Serves socket.io on the listening port, as the shipped server does. Off by default: most specs open no socket. */
  socket?: boolean;
  /** The app removes the root when it closes. Defaults to true for a root it made. */
  ownsRoot?: boolean;
}

export interface TestApp {
  app: INestApplication;
  root: string;
  clock: FakeClock;
  codeHost: FakeCodeHost;
  runner: FakeAgentRunner;
  /** The agent of the real research, plan, plan-improve, implement and code-review steps. */
  blocks: BlockAgentRunner;
  pipeline: PipelineService;
  url: string;
  /** The first admin's token, `SWARMLOOP_TOKEN` imported for `test-admin`, as a bearer: the API takes no request without a session or a token. */
  auth: { authorization: string };
  /** A bearer header for a personal token of `login`, a member unless `role` says admin. The person is made when new. */
  personToken(login: string, role?: Role): Promise<{ authorization: string }>;
  /** A cookie header for a live session of `login`. */
  sessionCookie(login: string): Promise<{ cookie: string }>;
  close(): Promise<void>;
  /** A restart: this app stops and a new one starts on the same root and database. The new app owns the root. */
  restart(): Promise<TestApp>;
}

/** The application, serving socket.io on its listening port when asked, as the shipped server does. */
function nestApplication(module: TestingModule, socket = false): INestApplication {
  const app = module.createNestApplication();
  if (socket) app.useWebSocketAdapter(new IoAdapter(app));
  return app;
}

/** The first admin exists unless the spec is about the first person to sign in. */
async function seedAdmin(people: PeopleService, login: string, seed = true): Promise<void> {
  if (seed) await people.seen(login);
}

/** Fills the step registry: scripted steps first, then the real ones this app is set to run. */
function wireSteps(
  module: TestingModule,
  steps: Map<StepName, Step>,
  options: TestAppOptions,
  root: string,
  codeHost: FakeCodeHost,
): void {
  for (const name of STEPS) {
    if (name === 'done') continue;
    steps.set(name, new ScriptedStep(name, module.get(StepKernel), module.get(AGENT_RUNNER), codeHost));
  }

  for (const name of options.realSteps ?? []) steps.set(name, realStep(module, name));

  // Research, plan and plan-improve are always the real steps, answered in blocks.
  for (const [name, real] of [
    ['research', module.get(ResearchStep)],
    ['plan', module.get(PlanStep)],
    ['plan-improve', module.get(PlanImproveStep)],
  ] as const) {
    steps.set(name, seededStep(real, module, root));
  }

  wireImplement(module, steps, options.realImplement ?? 'all');

  if (options.realReview ?? true) {
    steps.set('code-review', module.get(CodeReviewStep));
  }

  if (options.realHost) {
    steps.set('merge-request', module.get(MergeRequestStep));
    steps.set('pipeline', module.get(PipelineStep));
  }
}

/** The implement steps: real for every run, real for split parents only, or scripted. */
function wireImplement(module: TestingModule, steps: Map<StepName, Step>, realImplement: boolean | 'all'): void {
  if (realImplement === 'all') {
    steps.set('implement', module.get(ImplementStep));
    steps.set('implement-improve', module.get(ImplementImproveStep));
  } else if (realImplement) {
    // Only a split run takes the real step, so the runs of its subtasks go through the scripted one.
    const real = module.get(ImplementStep);
    const scripted = steps.get('implement') as Step;
    const runs = module.get(RunRepository);
    steps.set(
      'implement',
      Object.create(scripted, {
        execute: {
          value: async (key: string, stepOptions: StepOptions, snapshot?: StepSnapshot) => {
            const run = await runs.findRun(key);
            return (run && isEpic(run) ? real : scripted).execute(key, stepOptions, snapshot);
          },
        },
      }) as Step,
    );
  }
}

export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const ownsRoot = options.ownsRoot ?? options.root === undefined;
  const root = options.root ?? (await mkdtemp(join(tmpdir(), 'swarmloop-test-app-')));
  mkdirSync(root, { recursive: true });
  seedMigratedDatabase(root);
  const hostEnv = options.realHost
    ? { GITLAB_BASE_URL: 'https://gitlab.example', GITLAB_TOKEN: 'token', ...options.env }
    : options.env;
  const isolation = isolationEnv(root, hostEnv);
  const envFile = join(root, '.env');
  if (options.envFile !== false) await writeEnvOverrides(root, isolation);
  const clock = new FakeClock();
  const runner = options.runner ?? new ScriptedFakeAgentRunner();
  const blocks = options.blocks ?? new BlockAgentRunner();
  const codeHost = new FakeCodeHost();
  const steps = new Map<StepName, Step>();
  const registry = {
    get: (name: StepName) => steps.get(name) ?? null,
    describe: (env: SwarmloopEnv) => [...steps.values()].map((step) => step.describe(env)),
  };
  const module = await Test.createTestingModule({
    imports: [
      options.envFile === false
        ? SwarmloopConfigModule.forRoot(envFile, isolation)
        : SwarmloopConfigModule.forRoot(envFile),
      HistoryModule,
      AuthModule,
      PipelineModule,
      LiveModule,
      ProvidersModule,
      SandboxModule,
      ReadinessModule,
    ],
    controllers: [
      HealthController,
      ServerController,
      RunsController,
      ReadinessController,
      DoneLatelyController,
      OverviewController,
      BacklogsController,
      BacklogChatController,
      StatsController,
      BacklogFiguresController,
    ],
    providers: [
      RunQueriesService,
      QuestionHolds,
      RunListRows,
      RunUsageReader,
      EtaSummary,
      RunCommandsService,
      RunAnswersService,
      RunSubtaskCommandsService,
      SubtaskClose,
      RunRebaseService,
      PlanChatService,
      PlannerRunCommands,
      BacklogChatService,
      CommandHandlers,
      DoneLatelyService,
      DoneFigures,
      AllTimeFactsService,
      OverviewService,
      BacklogFiguresService,
      BacklogFacts,
      KeptOverview,
      LivePush,
      StatsReport,
      StatsPush,
      BacklogBriefs,
      BacklogLive,
      LiveGateway,
    ],
  })
    .overrideProvider(Clock)
    .useValue(clock)
    .overrideProvider(StepRegistry)
    .useValue(registry)
    .overrideProvider(AGENT_RUNNER)
    .useValue({
      run: async (launch: AgentRunInput) => {
        const input = {
          ...launch,
          root,
          outputFile: join(root, 'fake-agent-streams', `${launch.runKey}-${launch.step}.txt`),
        };
        rmSync(input.outputFile, { force: true });
        const answer = await runner.run(input.step, input);
        // A fake agent that wrote a stream to its file is read as the real process's stdout is: through the launch's parser.
        if (input.onOutput && existsSync(input.outputFile)) input.onOutput(readFileSync(input.outputFile, 'utf8'));
        const given = answer ?? (answersInBlocks(input.step) ? await blocks.run(input) : undefined);
        saidByReviewer(input, given);
        return given;
      },
    })
    .overrideProvider(SCREEN_CAPTURE)
    .useFactory({
      factory: (config: AppConfig) => options.screenCapture ?? new FakeScreenCapture(config),
      inject: [AppConfig],
    })
    .overrideProvider(SandboxService)
    .useValue({
      machine: () => Promise.resolve(undefined),
      knownMachine: () => undefined,
      assertReady: () => Promise.resolve(),
      kill: () => Promise.resolve(),
      attemptRunning: () => Promise.resolve(false),
      attemptAwaited: () => Promise.resolve(true),
      killAttempt: () => Promise.resolve(true),
      ...options.sandbox,
    })
    .compile();

  wireSteps(module, steps, options, root, codeHost);

  const app = nestApplication(module, options.socket);
  try {
    await app.listen(0, '127.0.0.1');
  } catch (error) {
    await module.close();
    if (ownsRoot) await removeCopyRoot(root);
    throw error;
  }
  if (options.reconcilerTimer) app.get(Reconciler).schedule();
  await app.get(BacklogPlanner).start();
  const server = app.getHttpServer() as Server;
  const address = server.address() as AddressInfo | null;
  if (!address || typeof address === 'string') {
    await app.close();
    if (ownsRoot) await removeCopyRoot(root);
    throw new Error('test app did not bind to a TCP port');
  }

  const people = app.get(PeopleService);
  const admin = 'test-admin';
  await seedAdmin(people, admin, options.seedAdmin);

  return {
    app,
    root,
    clock,
    codeHost,
    runner,
    blocks,
    pipeline: app.get(PipelineService),
    url: `http://127.0.0.1:${address.port}`,
    auth: { authorization: `Bearer ${options.env?.SWARMLOOP_TOKEN ?? ADMIN_TOKEN}` },
    personToken: async (login, role = 'member') => {
      await people.seen(login);
      if (role === 'admin') await people.setRole(admin, login, 'admin');
      const { value } = await app.get(PersonalTokens).create(login, 'test', null);
      return { authorization: `Bearer ${value}` };
    },
    sessionCookie: async (login) => {
      const session = await app.get(SessionService).create(login, 'gitlab');
      return { cookie: `${SESSION_COOKIE}=${session.id}` };
    },
    close: async () => {
      try {
        await app.close();
      } finally {
        if (ownsRoot) await removeCopyRoot(root);
      }
    },
    restart: async () => {
      await app.close();
      return createTestApp({ ...options, root, runner, blocks, ownsRoot });
    },
  };
}

/** What keeps one app apart from the machine and from other apps: its root, loopback, a free port and the token of the first admin. */
function isolationEnv(root: string, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    SWARMLOOP_API_PORT: '0',
    SWARMLOOP_API_HOST: '127.0.0.1',
    SWARMLOOP_ROOT: root,
    SWARMLOOP_TOKEN: ADMIN_TOKEN,
    ...overrides,
  };
}
