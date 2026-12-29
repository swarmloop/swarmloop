import { ConflictException, Injectable, Logger, Optional, UnprocessableEntityException } from '@nestjs/common';
import { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import { AppConfig } from '../../config/env/env';
import { missingCredential, runAgents } from '../../config/agents/agents';
import type { StoredAgents } from '../../contract/api';
import type { CommandEntity, RunEntity } from '../../history/entities';
import { CommandRepository } from '../../history/commands/command.repository';
import { refusedAsBusy, runBusy } from '../../history/commands/run-busy';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { readParkedConflict } from './parked-conflict';
import { stateOfStatus, storedState } from '../../history/run-state';
import { SKIPPED_NOTE } from '../../contract/states/run-state';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { blockedOnPerson } from '../../contract/states/waits';
import { isPlanned } from '../../contract/states/planned';
import { actionsFor } from '../../contract/commands/run-actions';
import type { CommandReceipt, CommandType, CommandView } from '../../contract/commands/command';
import { barrier } from '../../core/runtime/barrier';
import { KeyedQueue } from '../../core/runtime/concurrency/keyed-queue';
import { backgroundWork } from '../../core/runtime/background-work';
import { isHostOutage, SwarmloopError } from '../../core/errors/swarmloop-error';
import { ServerClosing } from '../../core/errors/server-closing';
import { RunStop } from '../../agent/run/stop';
import { CommandOutcomes } from './command-outcomes';
import { CommandRecovery } from './recovery';
import { commandView } from './command-view';
import { LiveHub } from '../../live/live.hub';
import { RunMoves } from '../../steps/shared/base-moves/run-moves';
import { outsideHaltScope } from '../../core/runtime/halt-scope';
import { startByOf } from './resume-sender';

interface CommandContext {
  commandId: string;
  /** Who asked: the login of a person, or the planner that gave the command; null for the server's own commands. */
  actor: string | null;
}

/** Runs a command against the run. The services that did the work before the command path are the handlers. */
export type CommandHandler = (
  key: string,
  payload: Record<string, unknown>,
  context: CommandContext,
) => Promise<unknown>;

export interface SubmitOptions {
  idempotencyKey?: string;
  expectedRevision?: number;
  create?: { targetPath: string | null; startedBy?: string | null; agents?: StoredAgents | null };
  /** Who asks: a person's login, or the planner that gives the command. Resume, replay and rebase by a person take over a run recorded as machine. */
  actor?: string | null;
}

/** The commands that make their person the owner of a run that was recorded as machine. */
const TAKEOVER_TYPES: readonly CommandType[] = ['resume', 'replay', 'rebase'];

/** A command that is accepted while a writer holds the run is refused. */
const BUSY_TYPES: readonly CommandType[] = ['start', 'resume', 'rebase'];

/**
 * The one door to a run. `accept` checks the transition and stores the command in one short transaction.
 * The executor then runs the commands of a run one at a time, except a Stop: it is the interrupt.
 */
@Injectable()
export class CommandService {
  private readonly logger = new Logger(CommandService.name);
  private readonly handlers = new Map<CommandType, CommandHandler>();
  private readonly queue = new KeyedQueue({ owner: 'CommandService' });
  private readonly work = backgroundWork.owner('CommandService');
  private readonly scheduled = new Set<string>();
  private readonly outcomes: CommandOutcomes;
  private readonly recovery: CommandRecovery;

  constructor(
    private readonly commands: CommandRepository,
    private readonly runs: RunRepository,
    private readonly runStop: RunStop,
    private readonly config: AppConfig,
    private readonly credentials: PersonalCredentials,
    private readonly userSettings: UserSettingRepository,
    private readonly documents: DocumentRepository,
    private readonly moves: RunMoves,
    @Optional() private readonly live?: LiveHub,
  ) {
    this.outcomes = new CommandOutcomes(commands, (id) => this.scheduled.has(id));
    this.recovery = new CommandRecovery(
      commands,
      runs,
      runStop,
      (id) => this.scheduled.has(id),
      (command, key) => this.schedule(command, key),
      (command, state, result) => this.tellEnded(command, state, result),
    );
  }

  /** The queued commands end before the server stops, and a command scheduled later is refused and logged. */
  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }

  register(type: CommandType, handler: CommandHandler): void {
    this.handlers.set(type, handler);
  }

  /** Stores the command and wakes the executor. */
  async accept(
    type: CommandType,
    key: string,
    payload: Record<string, unknown>,
    options: SubmitOptions = {},
  ): Promise<{ command: CommandEntity; run: RunEntity; replayed: boolean }> {
    const current = await this.runs.findRun(key);
    if (!current && options.create) {
      await this.assertCredentials(options.create);
    }
    const parked = await this.parkedOf(type, current);
    const accepted = await this.commands.accept({
      type,
      key,
      payload,
      idempotencyKey: options.idempotencyKey,
      expectedRevision: options.expectedRevision,
      create: options.create,
      actor: options.actor,
      takeOver: await this.takeOverOf(type, options.actor),
      admit: (run) => this.admit(type, key, run, parked, payload),
    });
    this.runs.notify(key);
    await barrier('after-accept');
    if (accepted.command.state === 'accepted') {
      this.schedule(accepted.command, key);
    }
    return accepted;
  }

  /** Stores a command of no run, queued under its scope, and wakes the executor. It moves no run. */
  async acceptScoped(
    type: CommandType,
    scope: string,
    payload: Record<string, unknown>,
    options: { idempotencyKey?: string; actor?: string | null } = {},
  ): Promise<CommandEntity> {
    const { command } = await this.commands.acceptScoped({ type, scope, payload, ...options });
    if (command.state === 'accepted') this.schedule(command, scope);
    return command;
  }

  /** The command for the person who asked it; null when it is missing or another person's (both null with sign-in off). */
  async view(id: string, actor: string | null): Promise<CommandView | null> {
    const stored = await this.commands.find(id);
    return stored && stored.actor === actor ? commandView(stored) : null;
  }

  /** The newest command of a run whose idempotency key starts with `prefix`: the record of the last try of an event. */
  latestByKeyPrefix(runId: number, prefix: string): Promise<CommandEntity | null> {
    return this.commands.latestByKeyPrefix(runId, prefix);
  }

  /** The commands of a run, whatever their type, in the order they were created, then stored. */
  listForRun(runId: number): Promise<CommandEntity[]> {
    return this.commands.listForRun(runId);
  }

  /** Whether a blocked run's Resume is checked against a conflict parked for implement, read before the transaction. */
  private async parkedOf(type: CommandType, run: RunEntity | null): Promise<boolean> {
    if (type !== 'resume' || !run) return false;
    const { state, reason } = storedState(run);
    return blockedOnPerson(state, reason) && (await readParkedConflict(this.documents, run));
  }

  private async takeOverOf(type: CommandType, actor: string | null | undefined) {
    if (!actor || !TAKEOVER_TYPES.includes(type)) return undefined;
    return { login: actor, agents: (await this.userSettings.read(actor))?.agents ?? null };
  }

  /**
   * A new run starts only when every agent it can use has a credential for its starter: theirs, else the server's.
   * A start that does not create the row, such as a backlog's start of a planned run, asks it before it starts.
   */
  async assertCredentials(create: NonNullable<SubmitOptions['create']>): Promise<void> {
    for (const { runtime } of runAgents(this.config.env, { agents: create.agents })) {
      if (!(await this.credentials.runtimeCredential(runtime, create.startedBy ?? null))) {
        throw new UnprocessableEntityException(missingCredential(runtime));
      }
    }
  }

  /** Accepts the command and answers with what the handler returned, as the route did before. */
  async submit<T>(
    type: CommandType,
    key: string,
    payload: Record<string, unknown>,
    options: SubmitOptions = {},
  ): Promise<{ value: T; receipt: CommandReceipt }> {
    const { command, run } = await this.accept(type, key, payload, options);
    const value = await this.outcome(command);
    return { value: value as T, receipt: await this.receiptOf(key, command, run) };
  }

  /** The receipt of an accepted command: its id, and the run's revision and state as they stand now. */
  async receiptOf(key: string, command: CommandEntity, run: RunEntity): Promise<CommandReceipt> {
    const after = (await this.runs.findRun(key)) ?? run;
    return { commandId: command.id, revision: after.revision, state: storedState(after).state };
  }

  /** Waits for the end of an accepted command: what its handler returned, or the error it ended with. */
  async outcome(command: CommandEntity): Promise<unknown> {
    const outcome = await this.outcomes.outcome(command);
    if (!outcome.ok) {
      throw outcome.error;
    }
    return outcome.value;
  }

  /** Settles the commands a process left behind and runs the accepted ones again (see `CommandRecovery`). */
  recover(): Promise<void> {
    return this.recovery.recover();
  }

  /** Runs the accepted commands of one run, such as a relaunch stored with a visit. A command this process holds is left alone. */
  runAccepted(key: string): Promise<void> {
    return this.recovery.runAccepted(key);
  }

  /** Tells the sockets of the command's actor that it ended, with its view as the finished row stores it. */
  private tellEnded(command: CommandEntity, state: 'succeeded' | 'failed' | 'superseded', result: unknown): void {
    const view = commandView({ ...command, state, result: JSON.stringify(result) });
    this.live?.commandEnded({ actor: command.actor, view });
  }

  private admit(
    type: CommandType,
    key: string,
    run: RunEntity | null,
    parkedConflict: boolean,
    payload: Record<string, unknown>,
  ): void {
    if (!run) return;
    const held = this.runs.held(run);
    if (type !== 'remove' && storedState(run).outcome === 'skipped') {
      throw new ConflictException(SKIPPED_NOTE);
    }
    if (BUSY_TYPES.includes(type) && held && !this.resumesHalted(type, key, payload)) {
      throw runBusy(key, run);
    }
    // A running row nobody holds is read as the failed run it will settle as; any other row is as it was stored.
    const state =
      run.status === 'running' && !held
        ? storedState({ ...run, ...stateOfStatus({ status: 'failed', stateReason: run.stateReason }) })
        : storedState(run);
    if (
      type === 'resume' &&
      blockedOnPerson(state.state, state.reason) &&
      !actionsFor(state.state, state.reason?.code ?? null, { parkedConflict }).includes('resume')
    ) {
      throw new ConflictException({
        statusCode: 409,
        message: 'run is blocked',
        error: 'Conflict',
        state: state.state,
        revision: run.revision,
      });
    }
    if (type === 'replay' && isPlanned(state.state, state.reason)) {
      throw new ConflictException({
        statusCode: 409,
        message: 'run has not started',
        error: 'Conflict',
        state: state.state,
        revision: run.revision,
      });
    }
  }

  /**
   * A person's or a planner's Resume may pass a held run while the run is halted: its interrupt waits for the drive to
   * leave. The machine's Resume does not, so a halted run stays with its halt.
   */
  private resumesHalted(type: CommandType, key: string, payload: Record<string, unknown>): boolean {
    return (
      type === 'resume' && this.runStop.halted(key) && startByOf({ payload: JSON.stringify(payload) }).by !== 'machine'
    );
  }

  private schedule(command: CommandEntity, key: string): void {
    if (this.scheduled.has(command.id)) return;
    this.scheduled.add(command.id);
    // A command runs outside the halt of whoever submitted it: only the command's own run can halt its work.
    outsideHaltScope(() => this.launch(command, key));
  }

  private launch(command: CommandEntity, key: string): void {
    if (command.type !== 'stop') {
      const queued = this.queue.run(key, () => this.execute(command, key));
      // A move is in flight from here to the end of its execution: no step of the run starts meanwhile.
      (command.type === 'rebase' ? this.moves.track(key, queued) : queued).catch((error: unknown) => {
        this.logger.warn(
          `${command.type} of ${key} did not run: ${error instanceof Error ? error.message : String(error)}`,
        );
        this.outcomes.refuse(command.id, error);
      });
      return;
    }
    void this.work.track(
      Promise.resolve()
        .then(() => this.execute(command, key))
        .catch((error: unknown) => {
          this.logger.error(
            `${command.type} of ${key} could not end: ${error instanceof Error ? error.message : String(error)}`,
          );
        }),
    );
  }

  /**
   * A replayed call can hold a snapshot older than the execution that ended, so its start is refused. Its waiters then
   * read the outcome the executor stored; only a superseded or missing command is a conflict.
   */
  private async refuseStart(command: CommandEntity, key: string): Promise<void> {
    let stored: CommandEntity | null;
    try {
      stored = await this.commands.find(command.id);
    } catch (error) {
      // A failed read writes nothing: the command may have ended, and execute's catch would mark it failed.
      this.outcomes.settle(command.id, { ok: false, error });
      return;
    }
    if (stored && ['executing', 'succeeded', 'failed'].includes(stored.state)) {
      await this.outcomes.settleStored(stored);
      return;
    }
    const error = new ConflictException(`${key} command was superseded`);
    if (stored?.state === 'superseded') {
      this.tellEnded(command, 'superseded', { error: { message: error.message } });
    }
    this.outcomes.settle(command.id, { ok: false, error });
  }

  private async execute(command: CommandEntity, key: string): Promise<void> {
    try {
      if (!(await this.commands.start(command.id))) {
        await this.refuseStart(command, key);
        return;
      }
      const handler = this.handlers.get(command.type as CommandType);
      if (!handler) {
        throw new SwarmloopError(`${command.type} has no handler`);
      }
      const payload = JSON.parse(command.payload) as Record<string, unknown>;
      const value = await handler(key, payload, { commandId: command.id, actor: command.actor });
      await this.commands.finish(command.id, 'succeeded', { value });
      this.tellEnded(command, 'succeeded', { value });
      if (command.runId !== null) this.runs.notify(key);
      this.outcomes.settle(command.id, { ok: true, value });
    } catch (error) {
      if (error instanceof ServerClosing) {
        // The server closes while the command waits: it stays executing, and the next start runs it again.
        this.outcomes.refuse(command.id, error);
        return;
      }
      this.logger.warn(`${command.type} of ${key} failed: ${error instanceof Error ? error.message : String(error)}`);
      const result = {
        error: {
          message: error instanceof Error ? error.message : String(error),
          // The time of the next automatic try, so a caller that waits for an outage knows when to ask again.
          ...(isHostOutage(error) ? { code: error.code, retryAt: error.retryAt } : {}),
          ...(refusedAsBusy(error) ? { code: ERROR_CODES.RUN_BUSY } : {}),
        },
      };
      // A refusal as busy is a wait: its key goes free, so the same event sent again runs.
      await this.commands
        .finish(command.id, 'failed', result, { releaseKey: refusedAsBusy(error) })
        .catch(() => undefined);
      this.tellEnded(command, 'failed', result);
      if (command.runId !== null) this.runs.notify(key);
      this.outcomes.settle(command.id, { ok: false, error });
    } finally {
      this.scheduled.delete(command.id);
    }
  }
}
