import { storeRun } from '../../../testing/store-run.spec-helpers';
import { DataSource } from 'typeorm';
import { meterDatabase } from '../../../api/database-meter.spec-helpers';
import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { MergeMode, MilestoneStatus, RequirementStatus } from '../../../contract/backlog/backlog';
import type { PipelineCheck } from '../../../integrations/code-host/code-host';
import type { CodeHostRegistry } from '../../../integrations/code-host/code-host.registry';
import { AppConfig } from '../../../config/env/env';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { TaskAttachments } from '../actions/task-attachments';
import { MilestoneDeletes } from '../actions/milestone-deletes';
import { MilestoneMoves } from '../actions/milestone-moves';
import { TaskMoves } from '../actions/task-moves';
import type { RepositoryDocs } from '../../../steps/shared/subtasks/repository-docs';
import { HostUnavailable, SwarmloopError } from '../../../core/errors/swarmloop-error';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { ChecksBaselineRepository } from '../../../history/checks-figures/checks-baseline.repository';
import { ChecksReportInputs } from '../../../history/checks-figures/report-inputs';
import { ChecksReportRepository } from '../../../history/checks-figures/checks-report.repository';
import { ChecksReportBuilder } from '../checks-report/report-builder';
import { ChecksReportPass } from '../checks-report/report-pass';
import { BacklogRepository, type BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { RunRepository } from '../../../history/runs/run.repository';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { storedState, writeRunState, type RunStateChange } from '../../../history/run-state';
import { isPlanned } from '../../../contract/states/planned';
import type { PipelineService } from '../../pipeline.service';
import type { MergeOutcome } from '../../../contract/states/run-state';
import { LiveHub } from '../../../live/live.hub';
import type { RemoteRepositories } from '../../../steps/prepare/remote-repositories.service';
import { MergeLanding } from '../../../steps/shared/publishing/merge-landing';
import type { MergedFilesRecord } from '../../../steps/shared/publishing/merged-files-record';
import { MainReruns } from '../../../steps/shared/ci-outage/main-reruns';
import { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import type { RepositoryOrigins } from '../../../steps/shared/git-work/repository-origins';
import type { RunNames } from '../../../steps/shared/reports/run-names';
import { FakeBacklogHost, pipelineOf } from '../../../testing/fakes/fake-backlog-host';
import type { CommandService } from '../../commands/command.service';
import { BacklogActionSupport } from '../actions/action-support';
import { BacklogActions } from '../actions/actions';
import { holdServices } from '../../../steps/shared/questions/question-holds.spec-helpers';
import { BacklogEvents } from '../events';
import { StopFacts } from '../../planner/stops/stop-facts';
import { StopHolder } from '../../planner/stops/stop-holder';
import { RunFacts } from '../planner/facts/run-facts';
import { CheckCommandRepository } from '../../../history/commands/check-command.repository';
import { backlogQueriesOn } from '../queries.spec-helpers';
import { BacklogRequirementActions } from '../actions/requirement-actions';
import { BacklogScopeActions } from '../actions/scope-actions';
import { BacklogTaskActions } from '../actions/task-actions';
import { TaskRunSkip } from '../actions/task-run-skip';
import { BacklogMerge } from './merge';
import type { ModuleRef } from '@nestjs/core';
import type { AgentDoor } from '../../../steps/shared/agent-start/agent-door';
import type { RunGuards } from '../../lifecycle/run-guards';
import { StartGate } from '../../commands/start-gate';
import type { CommandRepository } from '../../../history/commands/command.repository';
import { BlockedParts } from './blocked-parts';
import { EpicMainMoves } from './epic-main-moves';
import { PersonBlockHold } from './person-block-hold';
import { MainRebaseSend } from './rebase-send';
import type { MainEnvironmentTry } from './environment-try';
import { MainWaitWake } from './wait-wake';
import { RedMainWait } from './red-main-wait';
import type { MainHeld } from './held';
import type { RunRebase } from '../../../steps/run-rebase';
import { takesMainOf } from '../../../steps/shared/epics/epic-between-passes';
import type { RunEntity } from '../../../history/entities';
import { EpicFiles } from '../scheduling/epic-files';
import { OneActiveMilestone } from '../scheduling/one-active-milestone';
import { BacklogScheduler } from '../scheduling/scheduler';
import { PassState } from '../scheduling/tick/pass-state';
import { BacklogPassHealth } from '../scheduling/pass-health';
import { BacklogStartPort, type BacklogStart } from '../scheduling/start-port';
import { PlaceKeeper } from '../../places/place-keeper';
import { BacklogDeletes } from '../actions/backlog-deletes';
import type { RunFolders } from '../../lifecycle/run-folders';
import { Logger, type Type } from '@nestjs/common';
import type { SkipControls } from '../../commands/skip-run';
import { SubtaskEnd } from '../../subtasks/end';
import type { SubtaskPort } from '../../subtasks/port';

const NOW = '2026-11-12T10:00:00Z';

function check(status: PipelineCheck['status']): PipelineCheck {
  return {
    id: 1,
    name: 'test',
    app: '',
    status,
    durationMs: 1000,
    url: '',
    summary: '',
    annotations: [],
    workflow: true,
    counts: true,
  };
}

/** How the recording start port answers: the run is made, made and then the request times out, never made, or the backlog is paused just before the run is claimed. */
export type StartMode = 'ok' | 'timeout' | 'lost' | 'pause';

/** `no-ci` is a branch with no pipeline at all; `no-pipeline` is a new head with no pipeline yet on a branch that has CI. */
export type MainStyle = 'green' | 'red' | 'pending' | 'no-pipeline' | 'no-ci';

/** The remote repositories the actions harness can clone, by owner and name. */
const REMOTE_REPOSITORIES = ['acme/demo'];

/**
 * A remote whose clone makes the checkout of a known `owner/name` and answers its folder, and refuses any other.
 * The pick `acme/down` meets a code host outage.
 */
function remoteOf(checkouts: string | null, known: string[]): RemoteRepositories {
  return {
    clone: async (value: string) => {
      if (value === 'acme/down') throw new HostUnavailable('code.example', 'HTTP 503', '2026-11-28T12:00:00.000Z');
      if (checkouts === null || !known.includes(value)) {
        throw new SwarmloopError(`${value} is not a repository of the connected code hosts`);
      }
      const name = value.slice(value.lastIndexOf('/') + 1);
      mkdirSync(join(checkouts, name, '.git'), { recursive: true });
      return name;
    },
  } as unknown as RemoteRepositories;
}

/** A stand-in for the docs lists of a backlog's repositories: a spec sets `list`, which every repository gets, and is empty by default. */
export function docsFake() {
  const fake = {
    list: [] as string[],
    of: async (names: readonly string[]) => new Map(names.map((name) => [name, fake.list] as const)),
  };
  return { fake, docs: fake as unknown as RepositoryDocs };
}

/** The removals of deleted backlogs over a database; the run folders are a fake, the removals of runs are the command door's. */
export function deletesOver(
  app: { get<T>(token: Type<T>): T },
  config: AppConfig,
  support: BacklogActionSupport,
  commands: CommandService,
  keeper: PlaceKeeper,
): BacklogDeletes {
  const folders = { remove: async () => undefined } as unknown as RunFolders;
  return new BacklogDeletes(
    app.get(BacklogRepository),
    support,
    app.get(RunRepository),
    commands,
    folders,
    keeper,
    config,
  );
}

/**
 * The pipeline and the command door a skip of a backlog task works through, as fakes. An interrupt records the key of a run that
 * is not planned, and a run a drive has claimed keeps its interrupt waiting until `leave` is called for it, as a drive that has
 * not left does. The one command the skip sends is the supersede of the run's accepted commands, which the fake records nothing for.
 */
export function skipDriveFake(runs: RunRepository, stops: string[]) {
  const drives = new Map<string, { left: Promise<void>; leave: () => void }>();
  const pipeline = {
    claimed: (key: string) => drives.has(key),
    interrupt: async (key: string) => {
      const drive = drives.get(key);
      const run = await runs.findRun(key);
      if (run) {
        const { state, reason } = storedState(run);
        if (!isPlanned(state, reason)) stops.push(key);
      }
      await drive?.left;
      return { kind: 'left' as const, hold: { stopped: () => false, release: () => undefined } };
    },
  } as unknown as PipelineService;
  const commands = { supersede: async () => undefined } as unknown as CommandRepository;
  return {
    pipeline,
    commands,
    /** The skip controls a run's skip gets from the registration: its interrupt through the pipeline, its supersede through the commands. */
    controls: (): SkipControls => ({
      interrupt: (key) => pipeline.interrupt(key, { command: 'skip' }),
      supersede: (runId) => commands.supersede(runId),
    }),
    claim(key: string): void {
      let leave: () => void = () => undefined;
      const left = new Promise<void>((resolve) => (leave = resolve));
      drives.set(key, { left, leave });
    },
    leave(key: string): void {
      drives.get(key)?.leave();
      drives.delete(key);
    },
  };
}

/**
 * The part path of a skipped epic, as the real end of a part: each part is skipped through the drive fake's controls, and
 * closes no merge request. A skip of a part that a drive holds waits for `leave`, as in the real pipeline.
 */
export function partEndsFake(
  runs: RunRepository,
  documents: DocumentRepository,
  chat: PlanChatStore,
  drives: ReturnType<typeof skipDriveFake>,
): SubtaskPort {
  const ends = new SubtaskEnd(
    runs,
    documents,
    chat,
    { skipping: () => drives.controls(), closeMergeRequests: async () => undefined },
    new Logger('part-ends'),
  );
  return {
    skipping: () => drives.controls(),
    closeSkipped: (parent: RunEntity, part: RunEntity, reason: string) => ends.close(parent, part, reason),
  } as unknown as SubtaskPort;
}

/** The action service over a database, with a command door that records the stops and removals it is asked for, and removes a run's row on remove. */
function actionParts(
  db: Awaited<ReturnType<typeof repositoryDatabase>>,
  config: AppConfig,
  remote: RemoteRepositories,
) {
  const backlogs = db.app.get(BacklogRepository);
  const runs = db.app.get(RunRepository);
  const queries = backlogQueriesOn(db.app, db.clock);
  const hub = db.app.get(LiveHub);
  const support = new BacklogActionSupport(backlogs, db.clock);
  const stops: string[] = [];
  const commands = {
    submit: async (type: string, key: string) => {
      stops.push(`${type} ${key}`);
      if (type === 'remove') await runs.remove((await runs.findRun(key)) as RunEntity);
      return { value: undefined, receipt: {} };
    },
  } as unknown as CommandService;
  const keeper = new PlaceKeeper(db.app.get(RunRepository), config);
  const deletes = deletesOver(db.app, config, support, commands, keeper);
  const drives = skipDriveFake(runs, stops);
  const taskRun = new TaskRunSkip(
    db.app.get(RunRepository),
    db.app.get(DocumentRepository),
    db.app.get(PlanChatStore),
    drives.pipeline,
    partEndsFake(runs, db.app.get(DocumentRepository), db.app.get(PlanChatStore), drives),
  );
  const files = new AttachmentStore(config, db.clock);
  const docs = docsFake();
  const moves = new TaskMoves(backlogs, queries, db.clock, support, docs.docs);
  const attachments = new TaskAttachments(files, db.app.get(RunRepository), backlogs);
  const taskActions = new BacklogTaskActions(backlogs, queries, taskRun, db.clock, support, attachments, moves);
  const milestoneMoves = new MilestoneMoves(queries, support, moves);
  const requirementActions = new BacklogRequirementActions(queries, support);
  return {
    hub,
    docs: docs.fake,
    moves,
    queries,
    stops,
    drives,
    taskRun,
    files,
    epicFiles: new EpicFiles(backlogs, support, moves),
    deletes,
    actions: new BacklogActions(
      queries,
      db.clock,
      support,
      new BacklogScopeActions(backlogs, queries, db.clock, config, support, remote),
      taskActions,
      requirementActions,
      milestoneMoves,
      new MilestoneDeletes(queries, support, moves, milestoneMoves, attachments),
      deletes,
    ),
  };
}

/** A real database with the backlog tables, the fake backlog host and a recording start port; tick() drives the scheduler under the db's fake clock. */
export async function backlogHarness(parallel = 3) {
  const db = await repositoryDatabase();
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: db.root, RUNS_PARALLEL: parallel }));
  const backlogs = db.app.get(BacklogRepository);
  const runs = db.app.get(RunRepository);
  const fake = new FakeBacklogHost();
  const origins = new Map<string, { origin: string; project: string }>();
  const registry = {
    forRun: async () => registry,
    hostFor: async () => fake,
    forOrigin: (origin: string) => (fake.matchesOrigin(origin) ? fake.name : null),
    byName: () => fake,
  } as unknown as CodeHostRegistry;
  const repositoryOrigins = { of: async (repo: string) => origins.get(repo) } as unknown as RepositoryOrigins;
  const host = new RepositoryHost(
    repositoryOrigins,
    registry,
    { taskTitle: async () => null } as unknown as RunNames,
    new MainReruns(db.clock),
  );
  const documents = db.app.get(DocumentRepository);
  const accepts: { type: string; key: string; idempotencyKey?: string }[] = [];
  /** The payload each accepted command carried, by its idempotency key. */
  const payloads = new Map<string, unknown>();
  const rebase = { refusal: null as string | null };
  /** The commands as stored: what each ended as is what the next ones are made with, until the spec changes it. */
  const stored: { id: string; runId: number; idempotencyKey: string; state: string; result: string | null }[] = [];
  const ending = { state: 'succeeded', result: null as string | null };
  const commands = {
    accept: async (type: string, key: string, payload: unknown, options: { idempotencyKey?: string }) => {
      if (rebase.refusal !== null) throw new Error(rebase.refusal);
      const seen = stored.find((command) => command.idempotencyKey === options.idempotencyKey);
      if (seen) return { replayed: true, command: seen };
      accepts.push({ type, key, idempotencyKey: options.idempotencyKey });
      payloads.set(options.idempotencyKey as string, payload);
      const run = await runs.findRun(key);
      const command = {
        id: `command-${stored.length + 1}`,
        runId: run?.id ?? 0,
        idempotencyKey: options.idempotencyKey as string,
        ...ending,
      };
      stored.push(command);
      return { replayed: false, command };
    },
    latestByKeyPrefix: async (runId: number, prefix: string) =>
      [...stored].reverse().find((command) => command.runId === runId && command.idempotencyKey.startsWith(prefix)) ??
      null,
  } as unknown as CommandService;
  const commandRows = {
    latestByKeyPrefixOf: async (runIds: number[], prefix: string) =>
      new Map(
        runIds.map((runId) => [
          runId,
          [...stored]
            .reverse()
            .filter((command) => command.runId === runId && command.idempotencyKey.startsWith(prefix)),
        ]),
      ),
  } as unknown as CommandRepository;
  const runFacts = new RunFacts(
    runs,
    documents,
    db.app.get(CheckCommandRepository),
    db.app.get(VisitRepository),
    config,
  );
  const stopFacts = new StopFacts(documents, config, runFacts);
  const holder = new StopHolder(db.app.get(PlanChatStore), runs, backlogs, stopFacts, db.clock);
  const events = new BacklogEvents(
    backlogs,
    db.app.get(VisitRepository),
    host,
    db.app.get(PlanChatStore),
    holdServices(db.app, db.clock).holds,
    stopFacts,
    holder,
  );
  // No git in a unit spec: the record stores the merged_files document with one file, once every head is known.
  const record = {
    record: async (run: RunEntity, repos: string[], headOf: (repo: string) => Promise<string>) => {
      const heads = await Promise.all(repos.map(headOf)).catch(() => []);
      if (repos.length > 0 && heads.length === repos.length && heads.every(Boolean)) {
        await documents.putDocument(run, 'merged_files', 'src/a.ts');
      }
    },
  } as unknown as MergedFilesRecord;
  const names = { learnedRules: async () => [] } as unknown as RunNames;
  const landing = new MergeLanding(host, record, names);
  const merge = new BacklogMerge(backlogs, runs, repositoryOrigins, host, commands, events, landing);
  const epics = { held: new Set<string>() };
  const rebases = new MainRebaseSend(commands, commandRows, events, db.clock);
  const rebaser = {
    takesMainOf: (epics: RunEntity[]) => takesMainOf(documents, runs, epics),
  } as unknown as RunRebase;
  const blockedParts = new BlockedParts(
    documents,
    runs,
    new StartGate(commands, {} as RunGuards, {} as ModuleRef, {} as AgentDoor),
  );
  const epicMoves = new EpicMainMoves(
    backlogs,
    runs,
    rebaser,
    {
      holds: async (_key: string, repo: string, sha: string) => epics.held.has(`${repo}@${sha}`),
    } as unknown as MainHeld,
    host,
    rebases,
    blockedParts,
  );
  // No docker and no git: whether the environment of main builds is what a spec says; `running` is a try with no result yet.
  const environment = { builds: true, running: false, reads: [] as string[] };
  const mainEnvironment = {
    attempt: (repository: string) => {
      environment.reads.push(repository);
      return environment.running ? null : environment.builds;
    },
  } as unknown as MainEnvironmentTry;
  const hold = new RedMainWait(backlogs, runs, host);
  const mainWake = new MainWaitWake(backlogs, runs, host, hold, rebases, db.clock, documents, mainEnvironment, rebaser);
  const personBlocks = new PersonBlockHold(backlogs, runs, hold, blockedParts);
  const starts: BacklogStart[] = [];
  const mode = { current: 'ok' as StartMode };
  const port = new BacklogStartPort();
  port.register(async (start) => {
    if (mode.current === 'lost') {
      starts.push(start);
      throw new Error('start request failed');
    }
    if (mode.current === 'pause') {
      const run = (await runs.findRun(start.key)) as RunEntity;
      const backlog = (await backlogs.listBacklogs()).find((found) => found.id === run.backlogId);
      await backlogs.saveBacklog({ ...(backlog as NonNullable<typeof backlog>), paused: true });
    }
    // The start command takes the planned run: it leaves its wait for the backlog, unless the backlog is paused.
    const claimed = await runs.changeUnlessBacklogPaused(
      start.key,
      (run) => writeRunState(run, { status: 'waiting' }),
      start.revision,
    );
    if (!claimed) return 'paused';
    starts.push(start);
    if (mode.current === 'timeout') throw new Error('start request timed out');
    return 'started';
  });
  let position = 0;
  const { actions, stops, taskRun, epicFiles, deletes, moves } = actionParts(db, config, remoteOf(null, []));

  const health = new BacklogPassHealth(db.clock);
  // A restart makes a new keeper with the scheduler, as a restarted server would.
  const make = () => {
    const keeper = new PlaceKeeper(runs, config);
    const scheduler = new BacklogScheduler(
      backlogs,
      host,
      merge,
      events,
      port,
      config,
      db.clock,
      db.app.get(BacklogChatRepository),
      epicMoves,
      taskRun,
      mainWake,
      personBlocks,
      new OneActiveMilestone(backlogs),
      epicFiles,
      health,
      new ChecksReportPass(
        backlogs,
        db.app.get(ChecksReportInputs),
        db.app.get(ChecksReportRepository),
        db.app.get(ChecksBaselineRepository),
        new ChecksReportBuilder(db.app.get(ChecksReportInputs), db.app.get(ChecksReportRepository), db.clock),
        db.clock,
        db.app.get(DocumentRepository),
      ),
      documents,
      keeper,
      deletes,
    );
    return { scheduler, keeper };
  };
  let current = make();

  const harness = {
    db,
    backlogs,
    runs,
    documents,
    fake,
    /** The repository host over the fake code host, for the facts of events. */
    host,
    /** The hold of a run on a task or a main it waits for, as the gate before a step asks it. */
    hold,
    starts,
    /** The merge, the epic main moves and the main wake of the scheduler, to run on a list of backlogs a spec read earlier. */
    merge,
    epicMoves,
    mainWake,
    /** The pass that holds the runs that wait on a person while their task depends on an unsettled task. */
    personBlocks,
    /** The parts of a held epic that were blocked. */
    blockedParts,
    /** The pass that gives an epic's task the files of its parts. */
    epicFiles,
    /** The action service over the same database. */
    actions,
    /** The removals of deleted backlogs, the one the actions and the scheduler share. */
    deletes,
    /** The stop commands the actions asked for, as `stop <run key>`. */
    stops,
    /** The commands the merge asked for, in order. */
    accepts,
    payloads,
    /** Whether the last backlog pass failed. */
    health,
    /** What a pass reads of the stored backlogs, to hand to a sub-pass a spec calls on its own. */
    passState: () => PassState.read({ backlogs, documents }),
    /** The task moves, whose start hook chains every backlog once. */
    moves,
    /** The scheduler that tick() drives. */
    scheduler: () => current.scheduler,
    /** The place keeper of that scheduler. */
    keeper: () => current.keeper,
    /** A new scheduler over the same database, like a server that restarted. */
    restart() {
      current = make();
    },
    startMode(next: StartMode) {
      mode.current = next;
    },
    /** A repository on the fake host, with the state of its main. */
    setMain(repo: string, style: MainStyle = 'green') {
      const project = `acme/${repo}`;
      if (!origins.has(repo)) {
        origins.set(repo, { origin: FakeBacklogHost.originOf(project), project });
        fake.addProject(project);
      }
      const snapshots = {
        green: pipelineOf('success', [check('success')]),
        red: pipelineOf('failed', [check('failed')]),
        pending: pipelineOf('running', [check('running')]),
        'no-ci': null,
        'no-pipeline': pipelineOf('success', [check('success')]),
      };
      fake.setPipeline(project, snapshots[style]);
      // The branch has CI, but its new head has no pipeline yet.
      if (style === 'no-pipeline') fake.setHead(project, `${fake.headOf(project)}-next`);
    },
    /** What the epics' worktrees hold: the `<repo>@<head>` they already contain. */
    epics,
    /** Whether the environment of every main builds, whether its try still runs, and the repositories the passes asked for. */
    environment,
    /** What the commands sent from now on are stored as: `succeeded`, or `failed` with the result a failure leaves. */
    endCommandsAs(state: 'succeeded' | 'failed', result: string | null = null) {
      ending.state = state;
      ending.result = result;
    },
    /** Every command the merge sends from now on is refused with this message. */
    refuseRebase(message: string | null) {
      rebase.refusal = message;
    },
    /** A run for a task: done with a merge request in each of `requests`, or done by what MergeWatch saw, with the `delivery` list when given. */
    async seedDoneRun(
      key: string,
      requests: { repo: string; iid: number; branch?: string }[],
      outcome?: MergeOutcome,
      delivery?: string,
    ) {
      const run = (await runs.findRun(key)) ?? runs.newWaitingRun(key, null, 'ada');
      run.codeHost = fake.name;
      await storeRun(runs, run);
      const saved = (await runs.findRun(key)) as NonNullable<Awaited<ReturnType<RunRepository['findRun']>>>;
      writeRunState(saved, { status: 'done', merge: outcome });
      await storeRun(runs, saved);
      const refs = requests.map(
        ({ repo, branch }) => `project: acme/${repo}\nref: ${branch ?? `swarmloop/${repo}`}\nsha: s1\n`,
      );
      const lines = requests.map(
        ({ repo, iid }) =>
          `project: acme/${repo}\niid: ${iid}\nurl: https://backlog.example/acme/${repo}/${iid}\ndraft: false\n`,
      );
      if (lines.length > 0) await documents.putDocument(saved, 'merge_request', lines.join('\n'));
      if (refs.length > 0) await documents.putDocument(saved, 'pipeline_ref', refs.join('\n'));
      if (delivery) await documents.putDocument(saved, 'delivery', delivery);
      return saved;
    },
    seedBacklog(
      name: string,
      options: { owner?: string; repositories?: string[]; paused?: boolean; mergeMode?: MergeMode } = {},
    ): ReturnType<BacklogRepository['saveBacklog']> {
      return backlogs.saveBacklog({
        name,
        owner: options.owner ?? 'ada',
        repositories: options.repositories ?? ['web'],
        mergeMode: options.mergeMode ?? 'green',
        paused: options.paused ?? false,
        createdAt: NOW,
      });
    },
    /** Pauses or unpauses a backlog, as the pause and unpause actions do. */
    async setPaused(name: string, paused: boolean): Promise<void> {
      const backlog = await backlogs.findBacklog(name);
      await backlogs.saveBacklog({ ...(backlog as NonNullable<typeof backlog>), paused });
    },
    /** Sets the read-only repositories of a backlog, as the owner's access change does. */
    async setReadOnly(name: string, readOnly: string[]): Promise<void> {
      const backlog = await backlogs.findBacklog(name);
      await backlogs.saveBacklog({ ...(backlog as NonNullable<typeof backlog>), readOnly });
    },
    seedMilestone(
      backlogId: number,
      number: number,
      status: MilestoneStatus = 'active',
    ): ReturnType<BacklogRepository['saveMilestone']> {
      return backlogs.saveMilestone({ backlogId, number, title: `M${number}`, goal: '', status, createdAt: NOW });
    },
    seedRequirement(
      milestoneId: number,
      ref: string,
      status: RequirementStatus = 'open',
    ): ReturnType<BacklogRepository['saveRequirement']> {
      return backlogs.saveRequirement({ milestoneId, ref, text: ref, status });
    },
    /** A task; one given a `runKey` is a started task: its run holds that key and has left the wait for the backlog. */
    async seedTask(backlogId: number, slug: string, overrides: Partial<BacklogTaskRecord> = {}) {
      position += 1;
      const saved = await backlogs.saveTask({
        backlogId,
        milestoneId: null,
        slug,
        title: slug,
        description: `Do ${slug}`,
        repositories: ['web'],
        covers: [],
        depends: [],
        files: [`${slug}.ts`],
        proof: [],
        attachments: [],
        manual: false,
        fixesMain: null,
        tunesChecks: null,
        status: 'waiting',
        runKey: null,
        note: '',
        runNow: false,
        mergeOk: false,
        merged: {},
        madeBy: 'person',
        position,
        createdAt: NOW,
        ...overrides,
      });
      if (overrides.runKey && saved.runKey === null) {
        await runs.change(saved.key, (run) => writeRunState(run, { status: 'waiting' }));
        return { ...saved, runKey: saved.key };
      }
      return saved;
    },
    /**
     * A fix of main of `repository` that merged at `commit` after the run `after` started, as the pass reads it: a merged
     * task with `fixesMain`, whose row is done one second after that run was created.
     */
    /** A merged fix of main whose run was done before the epic `after` was created. */
    async mergeFix(backlogId: number, after: string, commit = 'fix-sha', repository = 'web') {
      const epic = (await runs.findRun(after)) as RunEntity;
      const fix = await this.seedTask(backlogId, 'main-fix', {
        fixesMain: repository,
        status: 'merged',
        merged: { [repository]: commit },
      });
      await runs.change(fix.key, (row) => {
        row.doneAt = new Date(Date.parse(epic.createdAt) - 5000).toISOString();
      });
      return fix;
    },
    /** Moves the run of a started task to a state, the way a step would. */
    async moveRun(key: string, change: RunStateChange) {
      const run = await runs.findRun(key);
      if (!run) throw new Error(`no run ${key}`);
      writeRunState(run, change);
      await storeRun(runs, run);
    },
    /** A subtask run of an epic, moved to a state. */
    async seedPart(epicKey: string, key: string, change: RunStateChange) {
      const part = runs.newWaitingRun(key, null, 'ada');
      part.parentRunId = ((await runs.findRun(epicKey)) as RunEntity).id;
      writeRunState(part, change);
      await storeRun(runs, part);
      return (await runs.findRun(key)) as RunEntity;
    },
    /** Marks the run an epic that splits into subtasks. */
    async markSplit(key: string) {
      const run = await runs.findRun(key);
      if (!run) throw new Error(`no run ${key}`);
      run.epicAt = '2026-01-01T00:00:00.000Z';
      await storeRun(runs, run);
      await documents.putDocument(run, 'subtasks', JSON.stringify([{ id: 'a', title: 'a', status: 'waiting' }]));
    },
    /** The task as stored now. */
    async task(backlogId: number, slug: string) {
      return (await backlogs.tasks(backlogId)).find((record) => record.slug === slug) as BacklogTaskRecord;
    },
    /** The slugs of the tasks started so far, in order. */
    started: () => starts.map((start) => start.key.replace(/-[0-9a-z]+$/, '')),
    tick: () => current.scheduler.tick(),
  };
  return harness;
}

export type BacklogHarness = Awaited<ReturnType<typeof backlogHarness>>;

/** Runs `body` over a backlog harness with `parallel` places, and closes the scheduler, the keeper and the database after it. */
export async function withBacklogHarness(
  body: (harness: BacklogHarness) => Promise<void>,
  parallel = 3,
): Promise<void> {
  const harness = await backlogHarness(parallel);
  try {
    await body(harness);
  } finally {
    await harness.scheduler().onModuleDestroy();
    await harness.keeper().onModuleDestroy();
    await harness.db.close();
  }
}

/** A backlog with one active milestone and a green web. */
export async function activeBacklog(harness: BacklogHarness, name = 'one', owner = 'ada') {
  harness.setMain('web');
  const backlog = await harness.seedBacklog(name, { owner });
  const milestone = await harness.seedMilestone(backlog.id as number, 1);
  return { id: backlog.id as number, milestoneId: milestone.id as number };
}

/** The action service and the queries over a real database whose checkouts root holds the given projects. */
export async function actionsHarness(projects: string[] = ['web', 'server']) {
  const db = await repositoryDatabase();
  const checkouts = mkdtempSync(join(tmpdir(), 'swarmloop-checkouts-'));
  for (const project of projects) mkdirSync(join(checkouts, project, '.git'), { recursive: true });
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: db.root, CHECKOUTS_ROOT: checkouts }));
  const backlogs = db.app.get(BacklogRepository);
  const { queries, actions, stops, drives, taskRun, hub, files, docs } = actionParts(
    db,
    config,
    remoteOf(checkouts, REMOTE_REPOSITORIES),
  );
  return {
    backlogs,
    chat: db.app.get(BacklogChatRepository),
    /** The live hub the backlog repository tells once a transaction has committed. */
    hub,
    queries,
    actions,
    /** The docs list the chain reads for the backlog's repositories; empty until a spec sets it. */
    docs,
    /** The attachment store the task actions claim files from. */
    files,
    /** The runs a skip interrupted, by key; a planned run is recorded nothing. */
    stops,
    /** The drives a skip waits on: `claim` holds a run's interrupt until `leave`. */
    drives,
    /** The path a backlog's skipped task takes to end its run. */
    taskRun,
    runs: db.app.get(RunRepository),
    documents: db.app.get(DocumentRepository),
    /** The call writer, which keeps what a paid call costs in the figures. */
    calls: db.app.get(AgentCallRepository),
    /** A read of the history database, for what a spec checks in its tables. */
    query: (sql: string): Promise<Record<string, unknown>[]> => db.app.get(DataSource).query(sql),
    /** Counts the statements the history database runs while a spec's callback does. */
    meter: meterDatabase(db.app.get(DataSource)),
    /** The recorded actions of a backlog, oldest first. */
    async actionEvents(name: string): Promise<{ facts: Record<string, string>; createdAt: string }[]> {
      const backlog = (await backlogs.findBacklog(name)) as NonNullable<
        Awaited<ReturnType<typeof backlogs.findBacklog>>
      >;
      return (await backlogs.events(backlog.id as number, 100)).filter((event) => event.kind === 'action').reverse();
    },
    async close() {
      rmSync(checkouts, { recursive: true, force: true });
      await db.close();
    },
  };
}
