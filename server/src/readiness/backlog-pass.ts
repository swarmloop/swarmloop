import { Injectable } from '@nestjs/common';
import { BacklogPassHealth } from '../pipeline/backlog/scheduling/pass-health';
import { ok, type Outcome } from './outcome';

const PREFIX = 'backlog pass failed: ';

/** The backlog pass as one item: a warning while the pass fails, never a failure, so that New run stays on. */
@Injectable()
export class ReadinessBacklogPass {
  constructor(private readonly health: BacklogPassHealth) {}

  outcome(): Outcome {
    const failure = this.health.current();
    if (!failure) {
      return ok('The backlog pass works', 'works');
    }
    const text = failure.message.startsWith(PREFIX) ? failure.message.slice(PREFIX.length) : failure.message;
    const first = text.endsWith(` (${failure.errorId})`) ? text.slice(0, -` (${failure.errorId})`.length) : text;
    return {
      status: 'warn',
      line: `The backlog pass fails since ${failure.since}: ${first} (${failure.errorId})`,
      short: 'pass fails',
      action: 'look up the error id in the server log and fix what it names; the next pass that works clears this',
    };
  }
}
