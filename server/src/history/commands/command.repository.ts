import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, LessThanOrEqual, Not, Repository } from 'typeorm';
import { Clock } from '../../core/clock';
import type { CommandState, CommandType } from '../../contract/commands/command';
import type { RunState } from '../../contract/states/run-state';
import { insertAcceptedCommand } from './accepted-command';
import { CommandEntity, RunEntity } from '../entities';
import { RunRepository } from '../runs/run.repository';
import { transaction } from '../database/transaction';
import type { StoredAgents } from '../../contract/api';
import { storedState, ownerColumns } from '../run-state';
import { LEGACY_MACHINE } from '../../contract/people/people';

interface AcceptInput {
  type: CommandType;
  key: string;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
  expectedRevision?: number;
  /** The login of the person who sent it. */
  actor?: string | null;
  /** Creates the run in the same transaction when it does not exist. */
  create?: { targetPath: string | null; startedBy?: string | null; agents?: StoredAgents | null };
  /** A person who takes over a run still recorded as `machine`, with the run's subtasks that are too. */
  takeOver?: { login: string; agents: StoredAgents | null };
  /** The pure policy. It throws to refuse the command. */
  admit: (run: RunEntity | null) => void;
}

interface AcceptScopedInput {
  type: CommandType;
  /** What the command is for, such as `repositories:<login>`. */
  scope: string;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
  actor?: string | null;
}

const ENDED_COMMAND_STATES = ['succeeded', 'failed', 'superseded'] as const satisfies readonly CommandState[];

interface Accepted {
  command: CommandEntity;
  run: RunEntity;
  /** The same key and payload came before: this is the stored command. */
  replayed: boolean;
}

/** The commands of the runs: the durable record of what a person asked for. */
@Injectable()
export class CommandRepository {
  constructor(
    private readonly clock: Clock,
    private readonly runs: RunRepository,
    @InjectRepository(CommandEntity) private readonly commands: Repository<CommandEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** One short transaction: the idempotency lookup, the policy, the command row and `runs.revision + 1`. */
  async accept(input: AcceptInput): Promise<Accepted> {
    const accepted = await transaction(this.dataSource, async (manager) => {
      const runTable = manager.getRepository(RunEntity);
      const commandTable = manager.getRepository(CommandEntity);
      let run = await runTable.findOneBy({ key: input.key });
      if (!run && !input.create) {
        throw new NotFoundException(`${input.key} is missing`);
      }
      const stored =
        run && input.idempotencyKey
          ? await commandTable.findOneBy({ runId: run.id, idempotencyKey: input.idempotencyKey })
          : null;
      if (stored) {
        if (stored.type !== input.type || !samePayload(stored.payload, input.payload)) {
          throw new UnprocessableEntityException('the idempotency key was used with another request');
        }
        return { command: stored, run: run!, replayed: true };
      }
      input.admit(run);
      if (run && input.expectedRevision !== undefined && run.revision !== input.expectedRevision) {
        throw conflict('REVISION_CONFLICT', `${input.key} changed since revision ${input.expectedRevision}`, run);
      }
      if (run && input.takeOver && run.startedBy === LEGACY_MACHINE) {
        const columns = ownerColumns(input.takeOver.login, input.takeOver.agents, this.clock.iso());
        await runTable.update({ id: run.id }, columns);
        await runTable.update({ parentRunId: run.id, startedBy: LEGACY_MACHINE }, columns);
      }
      const created = !run;
      if (!run) {
        run = await runTable.save(waitingRun(this.runs, input.key, input.create));
      }
      const now = this.clock.iso();
      if (input.type === 'stop' || input.type === 'remove') {
        await commandTable.update(
          { runId: run.id, state: 'accepted' satisfies CommandState },
          { state: 'superseded' satisfies CommandState, updatedAt: now },
        );
      }
      const command = await insertAcceptedCommand(manager, {
        runId: run.id,
        type: input.type,
        payload: JSON.stringify(created ? { ...input.payload, created } : input.payload),
        idempotencyKey: input.idempotencyKey ?? null,
        expectedRevision: input.expectedRevision,
        actor: input.actor,
        now,
      });
      await runTable.update({ id: run.id }, { revision: () => 'revision + 1' });
      return { command, run: await runTable.findOneByOrFail({ id: run.id }), replayed: false };
    });
    return accepted;
  }

  /** One short transaction for a command of no run: the idempotency lookup in its scope and the command row. No run is touched. */
  async acceptScoped(input: AcceptScopedInput): Promise<{ command: CommandEntity; replayed: boolean }> {
    return transaction(this.dataSource, async (manager) => {
      const stored = input.idempotencyKey
        ? await manager.getRepository(CommandEntity).findOneBy({
            scope: input.scope,
            idempotencyKey: input.idempotencyKey,
          })
        : null;
      if (stored) {
        if (stored.type !== input.type || !samePayload(stored.payload, input.payload)) {
          throw new UnprocessableEntityException('the idempotency key was used with another request');
        }
        return { command: stored, replayed: true };
      }
      const command = await insertAcceptedCommand(manager, {
        runId: null,
        scope: input.scope,
        type: input.type,
        payload: JSON.stringify(input.payload),
        idempotencyKey: input.idempotencyKey ?? null,
        actor: input.actor,
        now: this.clock.iso(),
      });
      return { command, replayed: false };
    });
  }

  find(id: string): Promise<CommandEntity | null> {
    return this.commands.findOneBy({ id });
  }

  /** The commands to run after a start, oldest first. */
  listAccepted(): Promise<CommandEntity[]> {
    return this.commands.find({ where: { state: 'accepted' }, order: { createdAt: 'ASC' } });
  }

  /** The key its queue is named by: the run key of a run command, the scope of a command of no run. */
  async keyOf(command: CommandEntity): Promise<string | null> {
    if (command.runId === null) return command.scope;
    const run = await this.dataSource.getRepository(RunEntity).findOneBy({ id: command.runId });
    return run?.key ?? null;
  }

  /** Takes an accepted command. False when another executor took it or it was superseded. */
  async start(id: string): Promise<boolean> {
    const taken = await this.commands.update(
      { id, state: 'accepted' },
      { state: 'executing', updatedAt: this.clock.iso() },
    );
    return (taken.affected ?? 0) > 0;
  }

  async finish(id: string, state: 'succeeded' | 'failed', result: unknown): Promise<void> {
    await this.commands.update({ id }, { state, result: JSON.stringify(result ?? null), updatedAt: this.clock.iso() });
  }

  /** The newest command of a run whose idempotency key starts with `prefix`; null when none. */
  async latestByKeyPrefix(runId: number, prefix: string): Promise<CommandEntity | null> {
    const escaped = prefix.replace(/[\\%_]/g, (char) => `\\${char}`);
    const found = await this.commands
      .createQueryBuilder('command')
      .where('command.runId = :runId', { runId })
      .andWhere("command.idempotencyKey LIKE :pattern ESCAPE '\\'", { pattern: `${escaped}%` })
      .orderBy('command.createdAt', 'DESC')
      .getMany();
    return found.find((command) => command.idempotencyKey?.startsWith(prefix)) ?? null;
  }

  /** The newest command of a run with that type; null when none. */
  async latestOfType(runId: number, type: CommandType): Promise<CommandEntity | null> {
    return this.commands
      .createQueryBuilder('command')
      .where('command.runId = :runId', { runId })
      .andWhere('command.type = :type', { type })
      .orderBy('command.createdAt', 'DESC')
      .getOne();
  }

  /** Removes the ended commands of no run that ended at or before `endedBefore`. Run commands go only with their run (`RunRepository.remove`). */
  async removeEndedOfNoRun(endedBefore: string): Promise<number> {
    const removed = await this.commands.delete({
      runId: IsNull(),
      state: In([...ENDED_COMMAND_STATES]),
      updatedAt: LessThanOrEqual(endedBefore),
    });
    return removed.affected ?? 0;
  }

  /** The commands a process took and has not finished. */
  listExecuting(): Promise<CommandEntity[]> {
    return this.commands.find({ where: { state: 'executing' }, order: { createdAt: 'ASC' } });
  }

  /** Gives a command that was executing back to the queue. */
  async requeue(id: string): Promise<void> {
    await this.commands.update({ id, state: 'executing' }, { state: 'accepted', updatedAt: this.clock.iso() });
  }

  /** The keys of the runs with a Stop that is accepted or executing: the stored intent. */
  async stoppingKeys(): Promise<string[]> {
    const stops = await this.commands.find({ where: { type: 'stop', state: In(['accepted', 'executing']) } });
    const keys = await Promise.all(stops.map((command) => this.keyOf(command)));
    return keys.filter((key): key is string => key !== null);
  }

  /** Every command of a run, oldest first, then in the order they were stored, whatever its state. */
  listForRun(runId: number): Promise<CommandEntity[]> {
    return this.commands
      .createQueryBuilder('command')
      .where('command.runId = :runId', { runId })
      .orderBy('command.createdAt', 'ASC')
      .addOrderBy('command.rowid', 'ASC')
      .getMany();
  }

  /** The ids among `runIds` that have a command other than a stop that is accepted or executing. One query. */
  async queuedRunIds(runIds: number[]): Promise<Set<number>> {
    if (runIds.length === 0) return new Set();
    const rows = await this.commands.find({
      select: { runId: true },
      where: { runId: In(runIds), state: In(['accepted', 'executing']), type: Not('stop') },
    });
    return new Set(rows.flatMap((row) => (row.runId === null ? [] : [row.runId])));
  }

  /** The commands of a run that are accepted or executing. */
  pending(runId: number): Promise<CommandEntity[]> {
    return this.commands.find({ where: { runId, state: In(['accepted', 'executing']) } });
  }
}

/** A 409 that names its cause and the current state. */
export function conflict(
  code: 'RUN_BUSY' | 'REVISION_CONFLICT',
  message: string,
  run: RunEntity,
  state?: RunState,
): ConflictException {
  return new ConflictException({
    statusCode: 409,
    message,
    error: 'Conflict',
    code,
    state: state ?? storedState(run).state,
    revision: run.revision,
  });
}

/** True for the 409 of `conflict('RUN_BUSY', ...)`: the door refused a command because the run is held. */
export function refusedAsBusy(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse();
  return typeof response === 'object' && (response as { code?: unknown }).code === 'RUN_BUSY';
}

function waitingRun(runs: RunRepository, key: string, create: AcceptInput['create']): RunEntity {
  return runs.newWaitingRun(key, create?.targetPath ?? null, create?.startedBy ?? null, create?.agents ?? null);
}

function samePayload(stored: string, incoming: Record<string, unknown>): boolean {
  const { created: _created, ...rest } = JSON.parse(stored) as Record<string, unknown>;
  return canonical(rest) === canonical(incoming);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([name, item]) => `${JSON.stringify(name)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
