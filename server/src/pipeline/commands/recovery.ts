import type { RunStop } from '../../agent/run/stop';
import type { CommandRepository } from '../../history/commands/command.repository';
import type { CommandEntity } from '../../history/entities';
import type { RunRepository } from '../../history/runs/run.repository';

/** The commands a dead process can leave executing that run again: each one's effects end the same however often it runs. */
const RUNS_AGAIN = new Set<string>(['stop', 'remove', 'rebase', 'replay', 'skip', 'resume']);

/** The commands a Stop of their run overtakes: a Stop created after one of these ends it, so it never runs again. */
const STOP_OVERTAKES = new Set<string>(['replay', 'skip', 'resume']);

/**
 * Settles the commands a dead process left behind and runs the accepted ones again. It is built by `CommandService`,
 * which passes the scheduling and the tell of an ended command.
 */
export class CommandRecovery {
  constructor(
    private readonly commands: CommandRepository,
    private readonly runs: RunRepository,
    private readonly runStop: RunStop,
    private readonly isScheduled: (id: string) => boolean,
    private readonly schedule: (command: CommandEntity, key: string) => void,
    private readonly tellEnded: (command: CommandEntity, state: 'succeeded' | 'failed', result: unknown) => void,
  ) {}

  /**
   * Settles the commands a process left behind. A Stop is kept: its run is halted and it runs again. Another
   * executing command is settled from the facts, an accepted one runs. A command this process holds is left alone.
   */
  async recover(): Promise<void> {
    for (const key of await this.commands.stoppingKeys()) this.runStop.halt(key, {});
    for (const command of await this.commands.listExecuting()) {
      if (this.isScheduled(command.id)) continue;
      await this.settleLost(command);
    }
    for (const command of await this.commands.listAccepted()) {
      const key = await this.commands.keyOf(command);
      if (key) this.schedule(command, key);
    }
  }

  /** Runs the accepted commands of one run, such as a relaunch stored with a visit. A command this process holds is left alone. */
  async runAccepted(key: string): Promise<void> {
    const run = await this.runs.findRun(key);
    if (!run) return;
    for (const command of await this.commands.pending(run.id)) {
      if (command.state === 'accepted') this.schedule(command, key);
    }
  }

  /**
   * A command a dead process took: a Stop, a Remove, a Rebase, a Replay, a Skip and a Resume run again, each with its
   * own id (each can be repeated: the journal resumes a half-done rebase, its push is by lease and each subtask move is
   * keyed by the tip; a Replay counts its generation and stores its instruction once per id, and a Skip's resume is keyed
   * by its id). A Replay, a Skip or a Resume that a Stop of its run was created after is overtaken: it is failed and runs
   * no more, so the Stop keeps the run stopped. A command whose run is done is confirmed, any other is failed.
   */
  private async settleLost(command: CommandEntity): Promise<void> {
    if (command.runId === null) {
      const result = { error: { message: 'server restarted' } };
      await this.commands.finish(command.id, 'failed', result);
      this.tellEnded(command, 'failed', result);
      return;
    }
    const overtaken = STOP_OVERTAKES.has(command.type) && (await this.stopAfter(command.runId, command.createdAt));
    if (!overtaken && RUNS_AGAIN.has(command.type)) {
      await this.commands.requeue(command.id);
      return;
    }
    const key = await this.commands.keyOf(command);
    const run = key ? await this.runs.findRun(key) : null;
    const succeeded = !overtaken && run?.status === 'done';
    const message = overtaken ? 'overtaken by a Stop' : 'server restarted';
    const result = succeeded ? { value: null } : { error: { message } };
    await this.commands.finish(command.id, succeeded ? 'succeeded' : 'failed', result);
    this.tellEnded(command, succeeded ? 'succeeded' : 'failed', result);
    if (key) this.runs.notify(key);
  }

  /** Whether the newest Stop of the run was created at or after the command: the Stop came after it. */
  private async stopAfter(runId: number, createdAt: string): Promise<boolean> {
    const stop = await this.commands.latestOfType(runId, 'stop');
    return stop !== null && stop.createdAt >= createdAt;
  }
}
