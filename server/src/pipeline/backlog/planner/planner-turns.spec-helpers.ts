import type { AgentHelper } from '../../../integrations/agent-runtime/agent-runtime';
import { UserSettingRepository } from '../../../history/accounts/user-setting.repository';
import { mkdirSync } from 'fs';
import { join } from 'path';
import type { BacklogTurnResult } from '../../../agent-result/definitions/backlog-turn';
import type { AgentRunResult } from '../../../agent/run/result';
import type { PricedRequest } from '../../../agent/stream/request-usage';
import type { SessionSlot } from '../../../agent/run/input';
import { AgentStepRepository } from '../../../history/visits/agent-step.repository';
import { root } from '../../../history/files/run-paths';
import { leaveSession } from '../../../testing/leave-session';
import { RunStop } from '../../../agent/run/stop';
import { AppConfig } from '../../../config/env/env';
import type { SandboxService } from '../../../sandbox/sandbox.service';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { LiveBacklog } from '../../../contract/backlog/chat';
import type { StateReason } from '../../../contract/states/run-state';
import { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import { DataSource } from 'typeorm';
import { AgentExchangeEntity } from '../../../history/agent-calls/agent-exchange.entity';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import { VisitStartRepository } from '../../../history/visits/visit-start.repository';
import { RuntimeCooldownRepository } from '../../../history/waits/runtime-cooldown.repository';
import { StepEventLog } from '../../../history/documents/step-event.log';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { AgentCallTextRepository } from '../../../history/agent-calls/agent-call-text.repository';
import type { Clock } from '../../../core/clock';
import type { BacklogChange } from '../../../live/change';
import { LiveHub } from '../../../live/live.hub';
import { memoryStoredModels, seedContexts } from '../../../agent/models/stored-models.spec-helpers';
import { AgentCallRecorder } from '../../../steps/shared/agent-start/agent-call-recorder';
import { AgentDoor } from '../../../steps/shared/agent-start/agent-door';
import { AgentLauncher } from '../../../steps/shared/agent-start/agent-launcher';
import { CallContexts } from '../../../steps/shared/agent-start/call-context';
import { LimitFailover } from '../../../steps/shared/limits/limit-failover';
import { SpendLimit } from '../../../steps/shared/limits/spend-limit';
import { TurnInput } from '../../../steps/shared/visits/turn-input';
import { emptyResult, resultAnswer } from '../../../testing/result-answer';
import { BacklogActionSupport } from '../actions/action-support';
import { backlogHarness } from '../main/backlog.spec-helpers';
import { BacklogPlanner } from './backlog-planner';
import { holdServices } from '../../../steps/shared/questions/question-holds.spec-helpers';
import { LeftQuestions } from './facts/left-questions';
import { PlannerTurnActions } from './actions';
import { PlannerBacklogCalls } from './backlog-calls';
import { PlannerRules } from './rules';
import { PlannerRunPort, type PlannerRunCommand } from './run-port';
import { eventFactsOf } from './planner-facts.spec-helpers';
import { BacklogTurnPrompt } from './turns/turn-prompt';
import { TurnBriefFiles } from './turns/turn-brief-files';
import { BacklogTurnRunner } from './turns/turn-runner';
import { RunReasons } from './facts/run-reason';
import { BacklogTurnState } from './turns/turn-state';
import { TurnTakes } from './turns/turn-takes';
import { TurnTies } from './turns/turn-ties';
import { backlogQueriesOn } from '../queries.spec-helpers';

/** One answer of the scripted planner agent: a turn result, a usage limit, a model host that did not answer, or a launch that fails. */
export type TurnAnswer = BacklogTurnResult | 'limit' | 'crash' | 'outage' | 'timeout';

/** The planner's agent: it answers every launch from a script and records what it was asked. */
export class ScriptedTurnAgent {
  constructor(private readonly root: string) {}

  readonly launches: {
    spentUsd: number;
    runtime: string;
    prompt: string;
    instructions?: string;
    mounts: { readonly?: boolean }[];
    helper?: AgentHelper;
    chatKey?: string;
    resumeChatId: string | null;
    freshPrompt?: string;
    timeLimitMs: number;
    continuePrompt?: string | null;
  }[] = [];
  /** The answers still to give; an empty script answers with a turn that does nothing. */
  script: TurnAnswer[] = [];
  /** Held back until a spec lets it go, so it can add messages while a turn runs. */
  gate: Promise<void> | null = null;
  /** Runs before the launch answers, with what the launch tells when its start waits. */
  started: ((told?: () => Promise<void>) => Promise<void>) | null = null;

  async run(input: {
    onRequest?: (request: PricedRequest) => void;
    onStartWait?: () => Promise<void>;
    spentUsd: number;
    runtime: string;
    step: string;
    prompt: string;
    instructions?: string;
    mounts: { readonly?: boolean }[];
    helper?: AgentHelper;
    sessionFile?: SessionSlot;
    runKey?: string;
    chatKey?: string;
    resumeChatId: string | null;
    freshPrompt?: string;
    timeLimitMs: number;
    continuePrompt?: string | null;
  }): Promise<AgentRunResult> {
    this.launches.push({
      spentUsd: input.spentUsd,
      runtime: input.runtime,
      prompt: input.prompt,
      instructions: input.instructions,
      mounts: input.mounts,
      helper: input.helper,
      chatKey: input.chatKey,
      resumeChatId: input.resumeChatId,
      freshPrompt: input.freshPrompt,
      timeLimitMs: input.timeLimitMs,
      continuePrompt: input.continuePrompt,
    });
    await this.started?.(input.onStartWait);
    await this.gate;
    const next = this.script.shift() ?? { say: '', actions: [] };
    const base = {
      ...emptyResult('time', 0, 1, new Date(0).toISOString()),
      killReason: null,
      tokensIn: 10,
      tokensOut: 5,
    };
    const answer = { ...this.answerOf(next, base), chatId: `chat-${input.chatKey ?? input.runKey}` };
    await leaveSession(input, answer.chatId, this.root);
    // Every launch streams its one model request, as a real agent does, so the log holds what it spent even when it dies.
    input.onRequest?.({
      messageId: `request-${this.launches.length}`,
      model: 'opus',
      parentToolUseId: null,
      input: 10,
      cacheRead: 0,
      cacheWrite: 0,
      output: 5,
      usd: answer.usd,
      price: null,
    });
    return answer;
  }

  private answerOf(next: TurnAnswer, base: AgentRunResult): AgentRunResult {
    if (next === 'limit') return { ...base, usd: 0.25, responseText: 'limit', limit: { window: '5-hour' } };
    if (next === 'outage') {
      return { ...base, usd: 0.25, responseText: '', outage: { host: 'api.anthropic.com', detail: 'API Error: 502' } };
    }
    // A time kill ends the process by a signal (SIGTERM), so its answer is never read.
    if (next === 'timeout') return { ...base, usd: 0.3, killReason: 'time', exitCode: 143, responseText: '' };
    if (next === 'crash') return { ...base, usd: 0.1, exitCode: 1, responseText: '' };
    return { ...base, usd: 0.5, responseText: resultAnswer('Done.', next) };
  }
}

/** A command the planner sent to a run, with its key. */
export interface SentRunCommand {
  command: PlannerRunCommand;
  key: string;
}

/**
 * The planner over a real database, the real scheduler and action service, and a scripted agent. The worktrees and the
 * prompt are stand-ins: their own specs cover them.
 */
export async function plannerTurnsHarness(
  env: Record<string, string | number> = {},
  processOf: (config: AppConfig, clock: Clock) => { run(input: never): Promise<AgentRunResult> } = (config) =>
    new ScriptedTurnAgent(root(config)),
) {
  const h = await backlogHarness();
  const { db } = h;
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: db.root, ...env }));
  const support = new BacklogActionSupport(h.backlogs, db.clock);
  const sent: SentRunCommand[] = [];
  const port = new PlannerRunPort();
  const failing = { next: null as Error | null };
  port.register(async (command, _owner, key) => {
    if (failing.next) {
      const error = failing.next;
      failing.next = null;
      throw error;
    }
    sent.push({ command, key });
  });
  const chat = db.app.get(BacklogChatRepository);
  const backlogCalls = new PlannerBacklogCalls(h.actions, support, h.backlogs);
  const { holds, passOn } = holdServices(db.app, db.clock);
  const turns = new PlannerTurnActions(
    h.backlogs,
    chat,
    new PlannerRules(h.backlogs, h.runs, holds, chat),
    backlogCalls,
    port,
    db.clock,
    new LeftQuestions(chat, holds, passOn, h.runs, h.backlogs, db.clock, new AttachmentStore(config, db.clock)),
  );
  const agent = processOf(config, db.clock) as ScriptedTurnAgent;
  const failover = new LimitFailover(
    config,
    db.clock,
    db.app.get(RuntimeCooldownRepository),
    db.app.get(VisitRepository),
  );
  const runStop = new RunStop();
  const startWait = { now: null as StateReason | null };
  const stores = new Map<string, (wait: StateReason | null) => Promise<void>>();
  const startWaits = {
    register: (key: string, store?: (wait: StateReason | null) => Promise<void>) => {
      if (store) {
        stores.set(key, store);
      }
    },
    changed: (key: string) => stores.get(key)?.(startWait.now),
  };
  const calls = db.app.get(AgentCallRepository);
  const recorder = new AgentCallRecorder(
    calls,
    h.runs,
    chat,
    new CallContexts(h.runs, h.backlogs, chat, db.app.get(VisitStartRepository)),
    db.clock,
  );
  const launcher = new AgentLauncher(
    agent as never,
    runStop,
    db.app.get(AgentStepRepository),
    failover,
    config,
    undefined,
    recorder,
    startWaits as never,
  );
  const failingOpen = { next: null as Error | null };
  const workspace = {
    opened: [] as string[],
    closed: [] as string[],
    open: async (_backlog: unknown, key: string) => {
      workspace.opened.push(key);
      if (failingOpen.next) {
        const error = failingOpen.next;
        failingOpen.next = null;
        throw error;
      }
      const folder = join(db.root, 'worktrees', key);
      mkdirSync(join(folder, 'web'), { recursive: true });
      return {
        workspace: folder,
        mounts: [{ hostPath: join(folder, 'web'), containerPath: '/work/web', readonly: true }],
        repositories: [{ name: 'web', address: null, commit: 'abc123' }],
      };
    },
    close: async (key: string) => {
      workspace.closed.push(key);
    },
  };
  const state = new BacklogTurnState(
    h.backlogs,
    chat,
    h.runs,
    db.app.get(DocumentRepository),
    eventFactsOf(db.app, h.host),
    new RunReasons(db.app.get(StepEventLog)),
    config,
  );
  const door = new AgentDoor(
    launcher,
    h.runs,
    db.app.get(VisitRepository),
    db.app.get(VisitStartRepository),
    db.app.get(DocumentRepository),
    new SpendLimit(h.runs, db.app.get(DocumentRepository), chat, config),
    config,
    runStop,
    db.clock,
    new TurnInput(chat),
    db.app.get(AgentCallTextRepository),
    db.app.get(AgentStepRepository),
    holdServices(db.app, db.clock).holds,
    db.app.get(PlanChatStore),
  );
  const brief = { fixed: null as string | null };
  // The brief is a stand-in that names the turn's own items, so turns over other items differ; the follow-up is
  // written by the real prompt over the real state.
  const prompt = {
    build: async (name: string, key: string) => {
      const items = await chat.itemsOfTurn(key);
      const own = [...items.messages.map((m) => `message ${m.id}`), ...items.events.map((e) => `event ${e.id}`)];
      const fresh = brief.fixed ?? `${own.map((item) => `${item}: `).join('')}plan ${name} in ${key}`;
      return { prompt: `changes for ${name} in ${key}`, fresh, seen: `seen by ${key}`, oldDecisions: 0 };
    },
    followUp: (...input: Parameters<BacklogTurnPrompt['followUp']>) =>
      new BacklogTurnPrompt(state, config).followUp(...input),
  };
  const takes = new TurnTakes(chat);
  const attachments = new AttachmentStore(config, db.clock);
  const live = new LiveHub();
  const models = memoryStoredModels(db.clock);
  seedContexts(models.rows, 'claude', { 'claude-opus-5-5': 1_000_000, 'claude-sonnet-5-5': 1_000_000 });
  const runner = new BacklogTurnRunner(
    h.backlogs,
    chat,
    db.app.get(UserSettingRepository),
    workspace as never,
    prompt as never,
    door,
    recorder,
    turns,
    config,
    runStop,
    attachments,
    calls,
    new TurnTies(h.backlogs, chat, h.runs),
    takes,
    models.stored,
    new TurnBriefFiles(h.backlogs, chat, config),
    live,
  );
  const shown: LiveBacklog[] = [];
  live.onBacklog((entry) => shown.push(entry));
  const changed: BacklogChange[] = [];
  live.onBacklogChanged((change) => changed.push(change));
  /** What the planner's sandbox was asked to stop, as a turn's key and its step; `onStop` runs at each stop. */
  const stops = { keys: [] as [string, string][], onStop: null as (() => void) | null };
  const planner = () =>
    new BacklogPlanner(
      h.backlogs,
      backlogQueriesOn(db.app, db.clock),
      chat,
      runner,
      turns,
      h.scheduler(),
      db.clock,
      takes,
      runStop,
      {
        stopRun: async (key: string, step: string) => {
          stops.keys.push([key, step]);
          stops.onStop?.();
          return 'gone';
        },
      } as unknown as SandboxService,
      config,
      h.deletes,
      live,
    );
  const started = planner();
  await started.start();
  const harness = {
    ...h,
    chat,
    calls,
    launcher,
    runner,
    brief,
    takes,
    attachments,
    planner: started,
    agent,
    runStop,
    stops,
    startWait,
    workspace,
    sent,
    shown,
    /** The backlog changes the planner told the hub of. */
    changed,
    /** A person's message and the wake the chat route gives it. */
    async say(backlogId: number, text: string): Promise<void> {
      await chat.addPersonMessage(backlogId, text, `message:${text}`, []);
      harness.planner.wake(backlogId);
    },
    /** The next command the planner sends to a run fails with this error. */
    failNextSend(error: Error) {
      failing.next = error;
    },
    /** The next opening of the turn's worktrees fails with this error. */
    failNextOpen(error: Error) {
      failingOpen.next = error;
    },
    /** The server stops and starts again: a new planner over the same database. */
    async restart(): Promise<void> {
      await harness.planner.onModuleDestroy();
      harness.planner = planner();
      await harness.planner.start();
    },
    /** A new planner over the same database that is not started, as the planner of another server process is. */
    restartWithoutStart(): void {
      harness.planner = planner();
    },
    /** The runtime's usage limit has been reached and ends in an hour. */
    async cool(runtime: string): Promise<void> {
      await db.app
        .get(RuntimeCooldownRepository)
        .set({ runtime, credential: 'env' }, db.clock.now() + 60 * 60_000, false);
    },
    /** A running turn of the backlog that has taken what waits, as the planner makes one before it runs the turn. */
    async openTurn(backlogId: number, turnKey: string): Promise<void> {
      await chat.saveTurn({
        backlogId,
        turnKey,
        status: 'running',
        reason: '',
        nextTryAt: null,
        createdAt: db.clock.iso(),
      });
      await chat.takeInto(backlogId, turnKey);
    },
    /** The rows the log holds for the turn's key, oldest first. */
    async logOf(turnKey: string) {
      return db.app
        .get(DataSource)
        .getRepository(AgentExchangeEntity)
        .find({ where: { turnKey }, order: { id: 'ASC' } });
    },
    /** A launch the server died in: an open row of the turn that already streamed a request costing `usd`. */
    async leaveOpen(turnKey: string, usd: number): Promise<number> {
      const id = await calls.open({
        kind: 'call',
        startedAt: db.clock.iso(),
        turnKey,
        step: 'backlog-plan',
        resumed: false,
        runtime: 'claude',
        model: 'opus',
        requestText: '',
      });
      await calls.addRequest(id, { model: 'opus', input: 10, cacheRead: 0, cacheWrite: 0, output: 5, usd, price: {} });
      return id;
    },
    /** The turns of the backlog, oldest first. */
    async turnsOf(backlogId: number) {
      return (await chat.turnsByStatus(['running', 'applied', 'done', 'failed', 'waiting'])).filter(
        (turn) => turn.backlogId === backlogId,
      );
    },
    /** The texts of the conversation, oldest first, as `author: text`. */
    async lines(backlogId: number): Promise<string[]> {
      return (await chat.lastMessages(backlogId, 100)).messages.map((item) => `${item.author}: ${item.text}`);
    },
    async close() {
      await harness.planner.onModuleDestroy();
      await h.scheduler().onModuleDestroy();
      await db.close();
    },
  };
  return harness;
}
