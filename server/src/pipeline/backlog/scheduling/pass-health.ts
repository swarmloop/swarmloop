import { Injectable } from '@nestjs/common';
import { Clock } from '../../../core/clock';
import type { LastPassFailure } from '../../../contract/views/run-summary';
import { reportFailure } from '../../../steps/shared/visits/step-failure';

/** Whether the last backlog pass failed. A failure keeps its first `since` while the failures go on. */
@Injectable()
export class BacklogPassHealth {
  private failure: LastPassFailure | null = null;

  constructor(private readonly clock: Clock) {}

  /** Writes the error's id with its stack to the server log, and keeps the failure. */
  failed(error: unknown): void {
    const { message, errorId } = reportFailure('backlog pass', error);
    this.failure = { message, errorId: errorId ?? '', since: this.failure?.since ?? this.clock.iso() };
  }

  succeeded(): void {
    this.failure = null;
  }

  current(): LastPassFailure | null {
    return this.failure;
  }
}
