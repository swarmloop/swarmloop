import Joi from 'joi';
import type { AgentNetwork, ProjectHosts } from '../image/manifest-types';

export const NETWORKS: AgentNetwork[] = ['registries', 'setup'];

/** Entries are checked against the ceiling by `checkHosts`, which gives each one its reason, so the schema only types them. */
export const hostsSchema = Joi.object({
  setup: Joi.array().items(Joi.string().allow('')),
  agent: Joi.array().items(Joi.string().allow('')),
}).unknown(true);

/** The `hosts` key of a manifest, or undefined when it names none. The agent's hosts need the agent to have the registries. */
export function projectHosts(
  hosts: ProjectHosts | undefined,
  network: AgentNetwork | undefined,
  fail: (message: string) => never,
): ProjectHosts | undefined {
  const setup = hosts?.setup ?? [];
  const agent = hosts?.agent ?? [];
  if (agent.length > 0 && network === 'setup') {
    fail('hosts.agent: is not allowed with "network": "setup"');
  }
  if (setup.length === 0 && agent.length === 0) {
    return undefined;
  }
  return { ...(setup.length > 0 ? { setup } : {}), ...(agent.length > 0 ? { agent } : {}) };
}
