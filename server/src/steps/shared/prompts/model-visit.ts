import type { DocumentDraft, SampleDraft, VisitDraft } from '../../../history/visits/visit';
import type { OpenedStep } from '../../step-run';
import type { StepName } from '../../../contract/steps/steps';
import { effortFields } from '../../../contract/steps/effort';
import type { EffortFields } from '../../../contract/steps/effort';
import type { KillReason } from '../../../core/errors/kill-reason';
import type { AgentRunResult } from '../../../agent/run/runner';
import { fromSamples } from '../../../history/visits/work-peaks';
import type { WorkPeaks } from '../../../history/visits/work-peaks';

/** How a visit killed by its agent's own limit is stored. */
export function visitKillReason(reason: KillReason): string {
  return `process killed: ${reason}`;
}

/** What the agent's result adds to a visit: its end and its spend. A step that ran no agent adds none. */
function agentPart(
  agent: AgentRunResult | null,
): Pick<VisitDraft, 'killReason' | 'tokensIn' | 'tokensOut' | 'usd' | 'resumed' | 'shellEdits'> {
  return {
    killReason: agent?.killReason ? visitKillReason(agent.killReason) : null,
    tokensIn: agent?.tokensIn ?? 0,
    tokensOut: agent?.tokensOut ?? 0,
    usd: agent?.usd ?? 0,
    resumed: agent?.resumed ?? false,
    shellEdits: agent?.shellEdits ?? 0,
  };
}

/** The agent's peak under its kept key: the repository's step. A visit with no agent sample has none. */
export function agentPeaks(
  opened: OpenedStep,
  step: string,
  agent: Pick<AgentRunResult, 'samples'> | null,
): Pick<VisitDraft, 'workPeaks'> {
  const samples = (agent?.samples ?? []).filter((sample) => sample.source === 'agent');
  const peaks = fromSamples({ repository: opened.run.projects ?? '', kind: 'agent', name: step }, samples);
  return peaks.length > 0 ? { workPeaks: peaks } : {};
}

/** The peaks of the step's other work (its setups and services) beside the agent's, each under its own key. */
function visitPeaks(
  opened: OpenedStep,
  step: string,
  agent: Pick<AgentRunResult, 'samples'> | null,
  other: WorkPeaks | undefined,
): Pick<VisitDraft, 'workPeaks'> {
  const peaks = [...(other?.list() ?? []), ...(agentPeaks(opened, step, agent).workPeaks ?? [])];
  return peaks.length > 0 ? { workPeaks: peaks } : {};
}

function wallDuration(nowMs: number, startedAt: string): number {
  const startedMs = Date.parse(startedAt);
  return Number.isFinite(startedMs) ? Math.max(0, nowMs - startedMs) : 0;
}

export function modelVisit(
  input: EffortFields & {
    opened: OpenedStep;
    now: number;
    step: StepName;
    mode: string;
    runtime: string;
    model: string;
    agent: AgentRunResult | null;
    /** The rows of the call log that the visit's launches wrote. */
    callIds?: number[];
    /** Samples of the step's other containers; the agent's come with `agent`. */
    samples?: SampleDraft[];
    /** The peaks of the step's other containers by their kept keys, beside the agent's own. */
    peaks?: WorkPeaks;
    status: string;
    exitCode: number;
    document?: DocumentDraft;
    documents?: DocumentDraft[];
  },
): VisitDraft {
  const now = new Date(input.now).toISOString();
  const agent = input.agent;
  const wallStart = input.opened.run.stepStartedAt ?? input.opened.startedAt ?? now;
  const documents = [...(input.document ? [input.document] : []), ...(input.documents ?? [])];
  return {
    step: input.step,
    runtime: input.runtime,
    model: input.model,
    ...effortFields(input),
    mode: input.mode,
    startedAt: wallStart,
    finishedAt: now,
    durationMs: wallDuration(input.now, wallStart),
    status: input.status,
    exitCode: input.exitCode,
    ...agentPart(agent),
    callIds: input.callIds,
    samples: [...(input.samples ?? []), ...(agent?.samples ?? [])],
    ...visitPeaks(input.opened, input.step, agent, input.peaks),
    document: null,
    documents: documents.length > 0 ? documents : undefined,
  };
}
