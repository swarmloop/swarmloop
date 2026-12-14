import { Injectable } from '@nestjs/common';
import { Clock } from '../../../core/clock';
import { reportFailure } from '../../../steps/shared/visits/step-failure';

/** The backlog pass that fails now: the text it ends with, its id in the server log, and since when it fails. */
interface PassFailure {
  message: string;
  errorId: string;
  since: string;
}

/** Whether the last backlog pass failed. A failure keeps its first `since` while the failures go on. */
@Injectable()
export class BacklogPassHealth {
  private failure: PassFailure | null = null;

  constructor(private readonly clock: Clock) {}

  /** Writes the error's id with its stack to the server log, and keeps the failure. */
  failed(error: unknown): void {
    const { message, errorId } = reportFailure('backlog pass', error);
    this.failure = { message, errorId: errorId ?? '', since: this.failure?.since ?? this.clock.iso() };
  }

  succeeded(): void {
    this.failure = null;
  }

  current(): PassFailure | null {
    return this.failure;
  }
}
