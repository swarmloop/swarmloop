import { constants } from 'node:os';
import { Logger } from '@nestjs/common';
import type { LoggerService } from '@nestjs/common';
import { backgroundWork } from './core/runtime/background-work';

// The server is process 1 of its container, so a signal it no longer handles is dropped.
// Ending its own process after the close is what lets Docker's restart bring it back.
const STOP_SIGNALS: NodeJS.Signals[] = ['SIGTERM', 'SIGINT'];

interface Closable {
  close(): Promise<void>;
}

interface SignalTarget {
  on(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
  exit(code: number): void;
}

/**
 * A stop signal is a planned restart. The first thing the closing server does is `leave`, which stores on the runs it
 * owns that it leaves them, before anything closes; a leave that fails is logged and the close goes on.
 */
export function closeOnStop(
  app: Closable,
  leave: () => Promise<void>,
  logger: Pick<LoggerService, 'log' | 'error'> = new Logger('ServerClose'),
  target: SignalTarget = process,
): void {
  let closing = false;
  const close = async (signal: NodeJS.Signals): Promise<void> => {
    logger.log(`Closing: ${signal}`);
    try {
      await leave();
    } catch (error) {
      logger.error(`Leave mark failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      await app.close();
      await backgroundWork.closeProcessOwners();
    } catch (error) {
      logger.error(`Close failed: ${error instanceof Error ? error.message : String(error)}`);
      target.exit(1);
      return;
    }
    logger.log('Closed');
    target.exit(128 + constants.signals[signal]);
  };
  for (const signal of STOP_SIGNALS) {
    target.on(signal, (received) => {
      if (closing) return;
      closing = true;
      void close(received);
    });
  }
}
