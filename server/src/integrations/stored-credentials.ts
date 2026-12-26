import type { RuntimeName } from './agent-runtime/agent-runtime';

export interface RuntimeCredential {
  name: string;
  value: string;
  /** The login whose credential this is, or null for the server's env. */
  owner: string | null;
}

/** What the integrations and the agent need of the secrets a person stored. */
export abstract class StoredCredentials {
  abstract fields(id: string, login: string): Promise<Record<string, string> | null>;
  abstract runtimeCredential(runtime: RuntimeName, login: string | null): Promise<RuntimeCredential | null>;
}
