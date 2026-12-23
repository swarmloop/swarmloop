import type { AgentRuntime, RuntimeKeys } from './agent-runtime';
import { envFields } from '../env-fields';
import type { Connection } from '../connection';
import type { ReadableLogEvent } from '../../contract/readable-log/events';
import { RUNTIME_NAMES, type RuntimeName } from './runtime-name';
export { RUNTIME_NAMES, type RuntimeName } from './runtime-name';
import { ClaudeRuntime } from './claude/claude.runtime';
import { CodexRuntime } from './codex/codex.runtime';
import { CursorRuntime } from './cursor/cursor.runtime';

const runtimes: Record<RuntimeName, AgentRuntime> = {
  cursor: new CursorRuntime(),
  claude: new ClaudeRuntime(),
  codex: new CodexRuntime(),
};

/** The three runtimes, one each. */
function allRuntimes(): AgentRuntime[] {
  return [runtimes.cursor, runtimes.claude, runtimes.codex];
}

export function runtimeFor(name: string): AgentRuntime {
  if (name === 'claude') {
    return runtimes.claude;
  }
  if (name === 'codex') {
    return runtimes.codex;
  }
  return runtimes.cursor;
}

export function runtimeForCommand(command: string): AgentRuntime {
  if (command === 'agent') {
    return runtimes.cursor;
  }
  if (command === 'codex') {
    return runtimes.codex;
  }
  return runtimes.claude;
}

/** How a person connects each runtime that offers a connection. */
export function runtimeConnections(): Connection[] {
  return allRuntimes().flatMap((runtime) => (runtime.connection ? [runtime.connection] : []));
}

/** The text without the signature lines of every runtime: each runtime takes out its own, and a runtime with none leaves the text as it is. */
export function withoutRuntimeSignatures(text: string): string {
  return allRuntimes().reduce((kept, runtime) => runtime.withoutSignature(kept), text);
}

/** The connections of the runtimes whose stream shows no paid use past the plan's limit: a spend cap there belongs at the provider. */
export function paidUseUnseenConnections(): Connection[] {
  return allRuntimes().flatMap((runtime) => (!runtime.readsPaidUse && runtime.connection ? [runtime.connection] : []));
}

/** The keys of every runtime, read from env names. A name that is absent or empty is left out. */
export function runtimeKeysOf(env: object): RuntimeKeys {
  return (
    envFields(
      env,
      RUNTIME_NAMES.flatMap((name) => runtimeFor(name).credentialNames),
    ) ?? {}
  );
}

/** The event of the first reader that reads the record, for old files that carry no runtime. A reader two runtimes share is asked once. */
export function logEventOfAnyRuntime(record: Record<string, unknown>): ReadableLogEvent | null {
  for (const read of new Set(allRuntimes().map((runtime) => runtime.logEvent))) {
    const event = read(record);
    if (event !== null) {
      return event;
    }
  }
  return null;
}
