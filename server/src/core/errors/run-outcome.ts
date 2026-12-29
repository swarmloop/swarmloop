import type { ErrorCode } from '../../contract/reasons/error-codes';
import type { PipelineResult } from './pipeline-result';

/**
 * What a start, a stop or a replay of a run does now. Callers read `kind` and `code`, never an exit code or a text.
 * The contract's RunOutcome (merged, closed, skipped) is a different type: this one is not imported there.
 */
export type RunOutcome =
  | { kind: 'started' }
  | { kind: 'waits'; for: string }
  | { kind: 'stopped' }
  | { kind: 'done' }
  | { kind: 'refused'; message: string; code?: ErrorCode };

/** The refused outcome of a refused result: its message and its code are kept, its exit code is dropped. */
export function refusedOutcome(result: PipelineResult): RunOutcome {
  return { kind: 'refused', message: result.message, code: result.code };
}
