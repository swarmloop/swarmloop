import type { StepEvent } from '../steps/step-events';

/** An agent event of an attempt with the output of its tool call, when it had one. */
export interface RawLogEvent {
  event: StepEvent;
  output: string | null;
}

/**
 * One page of an attempt's raw log, oldest first: its agent events with their tool outputs, redacted. `before` is the
 * lowest `seq` the page holds when earlier events exist, and null on the first event of the attempt.
 */
export interface RawLogPage {
  events: RawLogEvent[];
  before: number | null;
}
