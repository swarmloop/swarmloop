import type { LaunchResult } from '../visits/result-exchange';
import { isModelOutage, type ModelHostUnavailable } from '../limits/model-host-unavailable';
import { ResultInvalid } from '../questions/answer-errors';

interface KeptLaunch {
  result: LaunchResult | null;
  hostWait: ModelHostUnavailable | null;
  answerErrors: string[] | null;
}

/** What a failed launch leaves with the visit: its cost, the model host that did not answer, or the answer's errors. */
export function keptOf(error: unknown, result: LaunchResult | null): KeptLaunch {
  if (isModelOutage(error)) {
    return { result: error.result, hostWait: error, answerErrors: null };
  }
  if (error instanceof ResultInvalid) {
    return { result: error.result ?? result, hostWait: null, answerErrors: error.errors };
  }
  return { result, hostWait: null, answerErrors: null };
}
