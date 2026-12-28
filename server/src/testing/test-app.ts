import 'reflect-metadata';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { join } from 'path';
import { Test, type TestingModule } from '@nestjs/testing';
import { IoAdapter } from '@nestjs/platform-socket.io';
import {
  Module,
  type INestApplication,
  type Provider,
  type Type,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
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
import { RunFiles } from '../api/files/run-files';
import { RunListRows } from '../api/run-queries/run-list/rows';
import { RunUsageReader } from '../api/run-usage';
import { EtaSummary } from '../pipeline/eta-summary';
import { RunRebaseService } from '../api/run-commands/run-rebase.service';
import { ReadinessController } from '../api/system/readiness.controller';
import { RunsController } from '../api/runs.controller';
import { CommandsController } from '../api/run-commands/commands.controller';
import { ServerController } from '../api/system/server.controller';
import { ReadinessModule } from '../readiness/readiness.module';
import { AGENT_RUNNER, type AgentRunInput } from '../agent/run/runner';
import { SwarmloopConfigModule } from '../config/config.module';
import { AppConfig, type SwarmloopEnv } from '../config/env/env';
import { Clock } from '../core/clock';
import { backgroundWork } from '../core/runtime/background-work';
import { settleAll } from './settle-wait';
import { removeCopyRoot } from './git-fixture';
import { ADMIN_TOKEN, prepareAppEnvironment, type AppEnvironment, releaseAppDatabase } from './test-app-database';
import type { PostgresDatabase } from './postgres-database.spec-helpers';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import type { StepName } from '../contract/steps/steps';
import { HistoryModule } from '../history/history.module';
import { LiveModule } from '../live/live.module';
import { ProvidersModule } from '../integrations/providers.module';
import { RunningWork } from '../sandbox/containers/running-work';
import { SandboxModule } from '../sandbox/sandbox.module';
import { SandboxService } from '../sandbox/sandbox.service';
import { StepRegistry } from '../steps/step.registry';
import type { Step } from '../steps/step';
import { SCREEN_CAPTURE, type ScreenCapture } from '../steps/shared/screens/screen-capture';
import { FakeScreenCapture } from './fakes/fake-screen-capture';
import { PipelineModule } from '../pipeline/pipeline.module';
import { BacklogPlanner } from '../pipeline/backlog/planner/backlog-planner';
import { PipelineService } from '../pipeline/pipeline.service';
import { Reconciler } from '../pipeline/reconciler/reconciler';
import { BlockAgentRunner } from './result-answer';
import { FakeCodeHost, ScriptedFakeAgentRunner, ScriptedStep } from './test-app-steps';
import { wireSteps } from './test-app-wiring';
import { apiSurface } from './api-surface.spec-helpers';
import { ConnectionCatalogModule } from '../auth/connection-catalog.module';

export { ScriptedFakeAgentRunner, ScriptedStep };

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

/** The controllers the app mounts always, and the providers it declares always: `fullApi` adds the ones `ApiModule` has beyond them. */
const MOUNTED: Type[] = [
  HealthController,
  ServerController,
  RunsController,
  CommandsController,
  ReadinessController,
  DoneLatelyController,
  OverviewController,
  BacklogsController,
  BacklogChatController,
  StatsController,
  BacklogFiguresController,
];
const PROVIDED: Provider[] = [
  RunQueriesService,
  RunFiles,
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
  LivePush,
  StatsReport,
  StatsPush,
  BacklogBriefs,
  BacklogLive,
  LiveGateway,
];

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
  /** The app's clock: a new one that stands at 2026-01-01 unless a spec gives its own. `restart` gives the new app the old app's. */
  clock?: FakeClock;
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
  /** The database the app runs on: an `emptyDatabase()` for a spec that starts on an empty one. Without it the app gets its own migrated database. */
  database?: PostgresDatabase;
  /** The app removes the root when it closes. Defaults to true for a root it made. */
  ownsRoot?: boolean;
  /** Mounts every controller `ApiModule` declares, with the providers it declares, besides the ones the app has. Off by default: most specs use a few routes. */
  fullApi?: boolean;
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
  /** Resolves when the app's background work has ended, work it queued meanwhile included. */
  settled(): Promise<void>;
  close(): Promise<void>;
  /**
   * A restart: this app stops and a new one starts on the same root, database and clock. The new app owns the root, and
   * time goes on from this app's instant, so its boot works out what the process that stood here would.
   */
  restart(): Promise<TestApp>;
}

/**
 * The middleware of the shipped server: a request of a test app runs in its own request operation, applied by the one
 * `ApiModule.configure`. The module is loaded here, when the app boots, because loading it reads the environment and a
 * spec that boots `ApiModule` itself sets that environment after it has imported this file.
 */
@Module({})
class TestRequestOperations implements NestModule {
  async configure(consumer: MiddlewareConsumer): Promise<void> {
    const { ApiModule } = await import('../api/api.module');
    new ApiModule().configure(consumer);
  }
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

/** What an app leaves when it stops: its database, and its root when it owns it. */
async function removeApp(root: string, environment: AppEnvironment, ownsRoot: boolean): Promise<void> {
  try {
    await releaseAppDatabase(root, environment, ownsRoot);
  } finally {
    if (ownsRoot) await removeCopyRoot(root);
  }
}

export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const ownsRoot = options.ownsRoot ?? options.root === undefined;
  const root = options.root ?? (await mkdtemp(join(tmpdir(), 'swarmloop-test-app-')));
  mkdirSync(root, { recursive: true });
  const environment = await prepareAppEnvironment(root, options);
  const { isolation, envFile } = environment;
  const clock = options.clock ?? new FakeClock();
  const runner = options.runner ?? new ScriptedFakeAgentRunner();
  const blocks = options.blocks ?? new BlockAgentRunner();
  const codeHost = new FakeCodeHost();
  const steps = new Map<StepName, Step>();
  const registry = {
    get: (name: StepName) => steps.get(name) ?? null,
    describe: (env: SwarmloopEnv) => [...steps.values()].map((step) => step.describe(env)),
  };
  const surface = options.fullApi ? await apiSurface() : { controllers: [], providers: [] };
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
      TestRequestOperations,
      ...(options.fullApi ? [ConnectionCatalogModule] : []),
    ],
    controllers: [...MOUNTED, ...surface.controllers.filter((controller) => !MOUNTED.includes(controller))],
    providers: [...PROVIDED, ...surface.providers.filter((provider) => !PROVIDED.includes(provider))],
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
      killAttempt: () => Promise.resolve(true),
      work: new RunningWork(),
      stats: () => Promise.resolve({ cpuPercent: 0, rssBytes: 0 }),
      ...options.sandbox,
    })
    .compile();

  wireSteps(module, steps, options, root, codeHost);

  const app = nestApplication(module, options.socket);
  try {
    await app.listen(0, '127.0.0.1');
  } catch (error) {
    await module.close();
    await removeApp(root, environment, ownsRoot);
    throw error;
  }
  if (options.reconcilerTimer) app.get(Reconciler).schedule();
  await app.get(BacklogPlanner).start();
  const server = app.getHttpServer() as Server;
  const address = server.address() as AddressInfo | null;
  if (!address || typeof address === 'string') {
    await app.close();
    await removeApp(root, environment, ownsRoot);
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
    settled: settleAll,
    close: async () => {
      try {
        await app.close();
      } finally {
        await removeApp(root, environment, ownsRoot);
      }
    },
    restart: async () => {
      // A restart is a new process: the work the process that died still counts is not owed to the new one.
      backgroundWork.abandon();
      await app.close();
      return createTestApp({ ...options, root, runner, blocks, clock, ownsRoot });
    },
  };
}
