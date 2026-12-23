import { constants } from 'os';
import type { EffortFields } from '../../contract/steps/effort';
import type { ChatUsage } from '../stream/since-recorded';
import type { SampleDraft } from '../../history/visits/visit';
import type { LimitHit } from '../../integrations/agent-runtime/runtime-limit';
import type { ModelHostOutage } from '../../integrations/agent-runtime/runtime-outage';
import type { RuntimeName } from '../../integrations/agent-runtime/runtime-name';
import { killedByMemoryCap } from '../../sandbox/limits/memory-cap-kill';
import type { KillReason } from '../limits/limits';

export interface AgentRunResult {
  responseText: string;
  chatId: string | null;
  tokensIn: number;
  tokensOut: number;
  usd: number;
  /** The session totals the last result line reported, also when it reported the visit's own part. Null when it reported none. */
  reported?: ChatUsage | null;
  killReason: KillReason | null;
  exitCode: number;
  /** The signal that ended the process, when it ended by one that no kill of ours and no answer explains. */
  signal?: string;
  output?: string;
  /** The shell commands in the output that changed files, as the launch's runtime counts them. Absent counts as none. */
  shellEdits?: number;
  resumed: boolean;
  /** Set while the stream was read. A later check does not parse the log again. */
  decided?: boolean;
  /** A background task was stopped or killed after the result line, and the answer lacks a required section. */
  backgroundKilled?: boolean;
  /** A resumed launch whose output was only orphan notifications and an empty result. */
  orphanOnly?: boolean;
  /** Set when the launch ran on another agent than the one asked for, because the first was limited or cooling down. */
  agent?: { runtime: RuntimeName; model: string } & EffortFields;
  /** The launch ended on the provider's usage limit. Nothing was answered, and the launch is not an attempt. */
  limit?: LimitHit;
  /** The launch ended because its model host did not answer after the CLI's own retries. Whatever was said is no answer. */
  outage?: ModelHostOutage;
  calls: number;
  samples: SampleDraft[];
  durationMs: number;
  startedAt: string;
  finishedAt: string;
}

/**
 * The signal an end was caused by, read from its shell-style exit code (128 plus the signal's number). It is recorded
 * when no answer and no kill of ours explains the end. No signal is recorded for any other code, nor for the memory
 * cap's kill (exit 137 of a capped container that was not Stopped). A Stop explains nothing here: a Stopped launch
 * keeps its signal, so a Stopped capped launch that exits 137 records SIGKILL.
 */
export function endedBySignal(
  exitCode: number,
  explained: boolean,
  stopped: boolean,
  container: { memoryCapBytes?: number },
): { signal?: string } {
  const name = Object.entries(constants.signals).find(([, value]) => exitCode > 128 && value === exitCode - 128)?.[0];
  if (!name || explained) return {};
  const byCap = killedByMemoryCap({
    exitCode,
    memoryCapBytes: container.memoryCapBytes,
    killedBySwarmloop: false,
    stopped,
  });
  return byCap ? {} : { signal: name };
}

/** The signals that stop a container from outside: a restart or a stopped container sends them, an agent's crash does not. */
const STOPPING_SIGNALS = new Set(['SIGTERM', 'SIGKILL', 'SIGHUP']);

/**
 * Whether a launch ended by a stopping signal that no kill of ours, no answer and no memory cap explains: the container
 * was stopped from outside. Such an end is a wait with its next try. A crash signal is no such end: it fails the step.
 */
export function stoppedFromOutside(result: Pick<AgentRunResult, 'signal'>): boolean {
  return result.signal !== undefined && STOPPING_SIGNALS.has(result.signal);
}
