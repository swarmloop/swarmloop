import type { FlowView } from '../api';

/** Among the return lines from a step, the one with the latest time, or the first when none has one. */
export function newestFrom(returns: FlowView['returns'], from: string): FlowView['returns'][number] | undefined {
  let newest: FlowView['returns'][number] | undefined;
  for (const edge of returns) {
    if (edge.from === from && (!newest || (edge.at ?? '') > (newest.at ?? ''))) newest = edge;
  }
  return newest;
}
