import { adaptersOfFolders } from '../adapter-folders';
import type { CodeHostEnv } from './abstract-code-host';
import type { CodeHostAdapter } from './adapter';

let loaded: readonly CodeHostAdapter[] | undefined;

/** The adapters of every host folder next to this file, by name. Found on the first call and kept. */
export function codeHostAdapters(): readonly CodeHostAdapter[] {
  loaded ??= adaptersOfFolders<CodeHostAdapter>(__dirname);
  return loaded;
}

/** The adapter of a host name, or undefined for a name no host has. */
export function codeHostAdapter(name: string): CodeHostAdapter | undefined {
  return codeHostAdapters().find((adapter) => adapter.name === name);
}

/** The base URL of a host: the one in the env, else its public site. */
export function codeHostBaseUrl(adapter: CodeHostAdapter, env: CodeHostEnv): URL {
  return new URL(env[adapter.baseKey] || `https://${adapter.publicHost}`);
}
