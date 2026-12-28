import { storeRun } from '../../../testing/store-run.spec-helpers';
import type { BacklogTurnAction, BacklogTurnResult } from '../../../agent-result/definitions/backlog-turn';
import type { Type } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { Clock } from '../../../core/clock';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import type { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import type { BacklogRepository, BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { RunRepository } from '../../../history/runs/run.repository';
import { writeRunState, type RunStateChange } from '../../../history/run-state';
import type { CommandService, SubmitOptions } from '../../commands/command.service';
import { BacklogActionSupport } from '../actions/action-support';
import { BacklogActions } from '../actions/actions';
import { backlogQueriesOn } from '../queries.spec-helpers';
import { BacklogRequirementActions } from '../actions/requirement-actions';
import { BacklogScopeActions } from '../actions/scope-actions';
import { BacklogTaskActions } from '../actions/task-actions';
import { TaskAttachments } from '../actions/task-attachments';
import { MilestoneDeletes } from '../actions/milestone-deletes';
import { MilestoneMoves } from '../actions/milestone-moves';
import { TaskMoves } from '../actions/task-moves';
import { deletesOver, docsFake, partEndsFake, skipDriveFake } from '../main/backlog.spec-helpers';
import { PlaceKeeper } from '../../places/place-keeper';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { TaskRunSkip } from '../actions/task-run-skip';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import type { RemoteRepositories } from '../../../steps/prepare/remote-repositories.service';
import { holdServices } from '../../../steps/shared/questions/question-holds.spec-helpers';
import { LeftQuestions } from './facts/left-questions';
import { PlannerTurnActions } from './actions';
import { PlannerBacklogCalls } from './backlog-calls';
import { PlannerRules } from './rules';
import { PlannerRunPort, type PlannerRunCommand } from './run-port';
import { plannerDatabase } from './planner.spec-helpers';

/** A command the fake port was asked to send. */
export interface SentCommand {
  command: PlannerRunCommand;
  owner: string;
  key: string;
}

/** The turn's result a fake agent would answer: a message and the actions. */
export const turnResult = (say: string, ...actions: BacklogTurnAction[]): BacklogTurnResult => ({ say, actions });

/** What the planner's apply path is built from. */
interface PlannerParts {
  app: { get<T>(token: Type<T>): T };
  backlogs: BacklogRepository;
  chat: BacklogChatRepository;
  runs: RunRepository;
  clock: Clock;
  config: AppConfig;
  commands: CommandService;
  drives: ReturnType<typeof skipDriveFake>;
  port: PlannerRunPort;
}

/** The planner's apply path and the parts a spec reaches into, built the way the server wires them. */
export function plannerTurnActions({ app, backlogs, chat, runs, clock, config, commands, drives, port }: PlannerParts) {
  const queries = backlogQueriesOn(app, clock);
  const support = new BacklogActionSupport(backlogs, clock);
  const taskRun = new TaskRunSkip(
    runs,
    app.get(DocumentRepository),
    app.get(PlanChatStore),
    drives.pipeline,
    drives.commands,
    partEndsFake(runs, app.get(DocumentRepository), app.get(PlanChatStore), drives),
  );
  const docs = docsFake();
  const moves = new TaskMoves(backlogs, queries, clock, support, docs.docs);
  const attachments = new TaskAttachments(new AttachmentStore(config, clock), runs, backlogs);
  const taskActions = new BacklogTaskActions(backlogs, queries, taskRun, clock, support, attachments, moves);
  const remote = {
    clone: async (value: string) => {
      throw new SwarmloopError(`${value} is not a repository of the connected code hosts`);
    },
  } as unknown as RemoteRepositories;
  const scope = new BacklogScopeActions(backlogs, queries, clock, config, support, remote);
  const requirementActions = new BacklogRequirementActions(queries, support);
  const milestoneMoves = new MilestoneMoves(queries, support, moves);
  const actions = new BacklogActions(
    queries,
    clock,
    support,
    scope,
    taskActions,
    requirementActions,
    milestoneMoves,
    new MilestoneDeletes(queries, support, moves, milestoneMoves, attachments),
    deletesOver(app, config, support, commands, new PlaceKeeper(runs, config)),
  );
  const { holds, passOn } = holdServices(app, clock);
  const rules = new PlannerRules(backlogs, runs, holds, chat);
  const calls = new PlannerBacklogCalls(actions, support, backlogs);
  const left = new LeftQuestions(chat, holds, passOn, runs, backlogs, clock, new AttachmentStore(config, clock));
  const turns = new PlannerTurnActions(backlogs, chat, rules, calls, port, clock, left);
  return { rules, calls, turns, taskRun, docs: docs.fake };
}

/** The planner's apply path over a real database and a fake port that records what it is asked to send. */
export async function plannerHarness() {
  const db = await plannerDatabase();
  const runs = db.app.get(RunRepository);
  const stops: string[] = [];
  const commands = {
    submit: async (type: string, key: string, _payload: unknown, options?: SubmitOptions) => {
      stops.push(`${type} ${key} by ${options?.actor ?? 'no one'}`);
      return { value: undefined, receipt: {} };
    },
  } as unknown as CommandService;
  const drives = skipDriveFake(runs, stops);
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: db.root }));
  const sent: SentCommand[] = [];
  const failing = { next: null as Error | null };
  const port = new PlannerRunPort();
  port.register(async (command, owner, key) => {
    if (failing.next) {
      const error = failing.next;
      failing.next = null;
      throw error;
    }
    sent.push({ command, owner, key });
  });
  const { rules, calls, turns, taskRun, docs } = plannerTurnActions({
    app: db.app,
    backlogs: db.backlogs,
    chat: db.chat,
    runs,
    clock: db.clock,
    config,
    commands,
    drives,
    port,
  });

  let position = 0;
  const harness = {
    ...db,
    rules,
    calls,
    turns,
    taskRun,
    /** The docs list the chain reads for the backlog's repositories; a spec sets `of` to act between a turn's read and its claim. */
    docs,
    /** The commands the planner's turn submitted, as `<type> <run key> by <actor>`, and the runs a skip interrupted, by key. */
    stops,
    /** The drives a skip waits on: `claim` holds a run's interrupt until `leave`. */
    drives,
    sent,
    runs,
    /** The next command the port is asked to send fails with this error. */
    failNext(error: Error) {
      failing.next = error;
    },
    /** A backlog of `owner` with the milestone M1 active and the requirements M1.R1 and M1.R2 open. */
    async seed(repositories: string[] = ['web', 'server']) {
      const backlogId = await db.addBacklog('alpha', repositories);
      const milestone = await db.backlogs.saveMilestone({
        backlogId,
        number: 1,
        title: 'First',
        goal: 'Goal',
        status: 'active',
        createdAt: db.clock.iso(),
      });
      for (const ref of ['M1.R1', 'M1.R2']) {
        await db.backlogs.saveRequirement({ milestoneId: milestone.id as number, ref, text: ref, status: 'open' });
      }
      return { backlogId, milestoneId: milestone.id as number };
    },
    /** A task; one given a `runKey` is started: its run holds that key and has left the wait for the backlog. */
    async task(
      backlogId: number,
      milestoneId: number | null,
      slug: string,
      overrides: Partial<BacklogTaskRecord> = {},
    ) {
      position += 1;
      const saved = await db.backlogs.saveTask({
        backlogId,
        milestoneId,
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
        createdAt: db.clock.iso(),
        ...overrides,
      });
      if (overrides.runKey && saved.runKey === null) {
        await runs.change(saved.key, (run) => writeRunState(run, { status: 'waiting' }));
      }
      return saved;
    },
    /** A run the task holds, moved to a state the way a step would. */
    async run(key: string, change: RunStateChange) {
      const run = (await runs.findRun(key)) ?? runs.newWaitingRun(key, null, 'owner');
      writeRunState(run, change);
      await storeRun(runs, run);
    },
    async tasks(backlogId: number) {
      return db.backlogs.tasks(backlogId);
    },
    /** The texts of the planner's lines, oldest first. */
    async lines(backlogId: number): Promise<string[]> {
      return (await db.chat.lastMessages(backlogId, 100)).messages.map((message) => message.text);
    },
    async actionFacts(backlogId: number): Promise<Record<string, string>[]> {
      return (await db.backlogs.events(backlogId, 100))
        .filter((event) => event.kind === 'action')
        .reverse()
        .map((event) => event.facts);
    },
  };
  return harness;
}

type Harness = Awaited<ReturnType<typeof plannerHarness>>;

export async function withPlanner(body: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await plannerHarness();
  try {
    await body(harness);
  } finally {
    await harness.close();
  }
}
