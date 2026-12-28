import {
  isTaken,
  type CommandAccepted,
  type CommandReceipt,
  type CommandTaken,
  type CommandType,
} from '../../contract/commands/command';
import { delay } from '../../core/runtime/delay';
import type { CommandService, SubmitOptions } from '../../pipeline/commands/command.service';

/** The wait a route gives a command before it answers that the command is taken; the dashboard's proxy waits 10 s. */
const TAKEN_AFTER_MS = 8_000;

/** What a run's route answers: the command's end with its receipt, or taken when it is still at work. */
export type DispatchAnswer<T> = (T & CommandReceipt) | CommandTaken;

/** A taken command is accepted with 202; any other answer keeps the status the route sets. */
export function acceptedWhenTaken(response: { status(code: number): void }, result: object): void {
  if (isTaken(result)) response.status(202);
}

/** Every mutating route goes through here: accept the command, wait for its end up to `TAKEN_AFTER_MS`, add the receipt. */
export async function dispatchCommand<T extends object>(
  commands: CommandService,
  type: CommandType,
  key: string,
  payload: Record<string, unknown> | object,
  idempotencyKey: string | undefined,
  options: Pick<SubmitOptions, 'create' | 'actor'> & { expectedRevision?: number } = {},
): Promise<DispatchAnswer<T>> {
  const { expectedRevision, create, actor } = options;
  const { command, run } = await commands.accept(type, key, payload as Record<string, unknown>, {
    idempotencyKey: idempotencyKey?.trim() || undefined,
    expectedRevision,
    create,
    actor,
  });
  const timer = new AbortController();
  // A later rejection of the command's end is handled by the race, and the failure is stored and sent live anyway.
  const ended = await Promise.race([
    commands.outcome(command).then((value) => ({ ended: true as const, value })),
    delay(TAKEN_AFTER_MS, timer.signal).then(() => ({ ended: false as const })),
  ]).finally(() => timer.abort());
  const receipt = await commands.receiptOf(key, command, run);
  return ended.ended ? { ...(ended.value as T), ...receipt } : { taken: true, key, ...receipt };
}

/** Stores a command of no run and answers with its id at once. Its end reaches the caller as the `command` event. */
export async function acceptCommand(
  commands: CommandService,
  type: CommandType,
  scope: string,
  payload: Record<string, unknown>,
  idempotencyKey: string | undefined,
  actor: string | null,
): Promise<CommandAccepted> {
  const command = await commands.acceptScoped(type, scope, payload, {
    idempotencyKey: idempotencyKey?.trim() || undefined,
    actor,
  });
  return { commandId: command.id };
}
