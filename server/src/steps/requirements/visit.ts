import type { SampleDraft, VisitDraft } from '../../history/visits/visit';
import type { ErrorCode } from '../../contract/reasons/error-codes';
import type { KillReason } from '../../core/errors/kill-reason';
import type { RequirementsWrite } from '../../integrations/requirements-source/requirements-source';
import type { HttpCallDraft } from '../../core/errors/swarmloop-error';
import type { Artifact } from '../contract/artifact';
import { ARTIFACTS } from '../contract/artifacts';
import type { ArtifactValue } from '../contract/step-contract';

export interface RequirementsFinish {
  written: RequirementsWrite;
  calls: HttpCallDraft[];
  outcome: 'ok' | 'failed' | 'waiting';
  exitCode: number;
  message: string;
  /** Lines the handoff carries after the message. */
  notes?: string[];
  /** The error code of a failure or of a wait with a next try. */
  code?: ErrorCode;
  /** When the next automatic try happens, with `code` `HOST_UNAVAILABLE`. */
  retryAt?: string;
  body: string | null;
  /** What `body` is stored as. The requirements record unless this says otherwise. */
  artifact?: Artifact<string>;
}

export function requirementsVisit(samples: SampleDraft[], input: RequirementsFinish): Partial<VisitDraft> {
  return {
    exitCode: input.exitCode,
    killReason: input.written.killReason,
    tokensIn: input.written.tokensIn,
    tokensOut: input.written.tokensOut,
    usd: input.written.usd,
    samples,
    callIds: input.written.callIds,
    httpCalls: input.calls,
    resumed: input.written.resumed,
  };
}

export function requirementsOutputs(input: RequirementsFinish): ArtifactValue[] {
  return input.body ? [{ artifact: input.artifact ?? ARTIFACTS.requirements, value: input.body }] : [];
}

export function stopReason(
  key: string,
  written: RequirementsWrite,
): Pick<RequirementsFinish, 'outcome' | 'message'> | null {
  if (ceiling(written.killReason)) {
    return { outcome: 'failed', message: `${key} requirements stopped: ${written.killReason}` };
  }
  if (written.killReason === 'time' || written.killReason === 'idle') {
    return { outcome: 'failed', message: `${key} requirements killed: ${written.killReason}` };
  }
  if (!written.body.trim()) {
    return { outcome: 'failed', message: 'requirements record is empty' };
  }
  return null;
}

export function emptyWrite(): RequirementsWrite {
  return {
    body: '',
    calls: 0,
    usd: 0,
    tokensIn: 0,
    tokensOut: 0,
    callIds: [],
    killReason: null,
    samples: [],
    resumed: false,
  };
}

function ceiling(reason: KillReason | null): boolean {
  return reason === 'usd' || reason === 'tokens';
}
