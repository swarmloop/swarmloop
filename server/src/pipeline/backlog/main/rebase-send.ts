import { Injectable, Logger } from '@nestjs/common';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { outsideWaitOf } from '../../../contract/states/waits';
import { Clock } from '../../../core/clock';
import type { RunEntity } from '../../../history/entities';
import { CommandService } from '../../commands/command.service';
import { BacklogEvents } from '../events';

/** One try to bring main into a run: whose backlog and task it is for, the command's key and payload, and the heads it names. */
interface MainRebase {
  backlogId: number;
  task: string;
  run: RunEntity;
  /** The key of the move; each head moves a run once. */
  key: string;
  payload: Record<string, unknown>;
  /** The repositories at their heads, as the rebase-refused event names them. */
  head: string;
}

/**
 * Sends a run the `rebase` command once per key. The last try is read from the stored command: one that failed for a
 * reason of its own is written as the rebase-refused event and not sent again; one that failed on a code host outage
 * is sent again once, after the next try the outage named.
 */
@Injectable()
export class MainRebaseSend {
  private readonly logger = new Logger(MainRebaseSend.name);

  constructor(
    private readonly commands: CommandService,
    private readonly events: BacklogEvents,
    private readonly clock: Clock,
  ) {}

  /** Sends the command once per key; true when a new command was accepted, false when nothing went to the run. */
  async send({ backlogId, task, run, key, payload, head }: MainRebase): Promise<boolean> {
    const last = await this.lastTry(run, key);
    let idempotencyKey = key;
    if (last) {
      if (last.state !== 'failed') return false;
      const { message, retryAt } = failureOf(last);
      if (retryAt === null) {
        await this.events.rebaseRefused(backlogId, { task, head, message });
        return false;
      }
      if (Date.parse(retryAt) > this.clock.now()) return false;
      idempotencyKey = `${key}-after-${last.id}`;
    }
    try {
      const { replayed } = await this.commands.accept('rebase', run.key, payload, { idempotencyKey });
      return !replayed;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`${run.key} did not take main: ${message}`);
      await this.events.rebaseRefused(backlogId, { task, head, message });
      return false;
    }
  }

  /** The newest command of this move: the try after an outage when there is one, else the first. */
  private async lastTry(run: RunEntity, key: string) {
    const after = await this.commands.latestByKeyPrefix(run.id, `${key}-after-`);
    if (after) return after;
    const first = await this.commands.latestByKeyPrefix(run.id, key);
    return first?.idempotencyKey === key ? first : null;
  }
}

/**
 * Why a command failed, and when the next try of a code host outage is; no time for any other reason. A stored error
 * with a retryAt and no code was written before the code was stored: a code host outage was the only failure that
 * ever stored a retryAt.
 */
function failureOf(command: { result: string | null }): { message: string; retryAt: string | null } {
  const stored = JSON.parse(command.result ?? 'null') as {
    error?: { message?: string; code?: string; retryAt?: string };
  } | null;
  const error = stored?.error;
  const wait = outsideWaitOf({
    ...error,
    code: error?.code ?? (error?.retryAt === undefined ? undefined : ERROR_CODES.HOST_UNAVAILABLE),
  });
  const message = error?.message ?? 'the rebase failed';
  return wait?.code === ERROR_CODES.HOST_UNAVAILABLE ? { message, retryAt: wait.retryAt } : { message, retryAt: null };
}
