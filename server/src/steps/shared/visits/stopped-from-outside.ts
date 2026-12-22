import { ModelHostUnavailable } from '../limits/model-host-unavailable';
import type { LaunchResult } from './result-exchange';

/**
 * An agent's launch ended by a signal that no kill of ours explains (no Stop of a person): its container was stopped from
 * outside, or the agent crashed. It is a wait on the outside like a model host that does not answer, so every place that
 * takes that wait takes this one, with its next try.
 */
export class AgentStoppedFromOutside extends ModelHostUnavailable {
  constructor(signal: string, result: LaunchResult) {
    super({ host: 'agent container', detail: `stopped from outside by ${signal}` }, result);
    this.name = 'AgentStoppedFromOutside';
  }
}
