import type { Logger } from '@nestjs/common';
import type { CommandService } from '../commands/command.service';
import { ServerClosing } from '../../core/errors/server-closing';

/** What a planner's reply asks a run to do: the command, its payload and the key of the message or stop entry that asked. */
export interface Act {
  command: 'resume' | 'replay' | 'skip';
  payload: Record<string, unknown>;
  /** The key of the first message or stop entry the act answers: it names the event in the idempotency key. */
  first: string;
}

/**
 * Sends a planner's act as a command to its target: the run or the epic the act is for.
 * Returns the refusal's text when the command is refused, which is logged.
 * Returns null when it was sent.
 */
export async function sendAct(
  commands: CommandService,
  logger: Logger,
  target: string,
  act: Act,
): Promise<string | null> {
  try {
    await commands.submit(act.command, target, act.payload, { idempotencyKey: `${act.command}-${act.first}` });
    return null;
  } catch (error) {
    // The server closes: the act is not refused, and the command runs at the next start.
    if (error instanceof ServerClosing) return null;
    const why = error instanceof Error ? error.message : String(error);
    logger.warn(`${target}: the planner's ${act.command} was refused: ${why}`);
    return why;
  }
}
