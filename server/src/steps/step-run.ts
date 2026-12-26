import type { LimitState, StateReason } from '../contract/states/run-state';
import type { RunEntity, StepStatEntity } from '../history/entities';
import type { FlowRepository } from '../history/documents/flow.repository';
import { storedState, writeRunState } from '../history/run-state';
import type { RunRepository } from '../history/runs/run.repository';
import type { VisitRepository } from '../history/visits/visit.repository';
import type { VisitDraft } from '../history/visits/visit';
import { barrier } from '../core/runtime/barrier';
import type { PipelineResult } from '../core/errors/pipeline-result';
import { settle } from '../core/errors/pipeline-result';
import type { StepName } from '../contract/steps/steps';
import type { Clock } from '../core/clock';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { ARTIFACTS } from './contract/artifacts';
import { stoppedEndReason } from './step-error-end';
import { reasonText } from './contract/route';

export interface OpenedStep {
  run: RunEntity;
  attemptId: string;
  prior: RunEntity | null;
  previousStep: string;
  previousStatus: string;
  started: number;
  startedAt: string;
  /** The visits of the run, read once when the step opened; closing the step adds its own visit. */
  stats: StepStatEntity[];
}

function failureText(line: string): string {
  return line
    .split('\n')
    .map((item, index) => (index === 0 ? item.replace(/^\d{4}-\d{2}-\d{2}T\S+\s+/, '') : item))
    .join('\n')
    .trim();
}

export async function openStep(
  runs: RunRepository,
  visits: VisitRepository,
  clock: Clock,
  key: string,
  step: StepName,
  runner: 'agent' | 'split' = 'agent',
): Promise<OpenedStep> {
  const started = clock.now();
  const prior = await runs.findRun(key);
  const run = await runs.begin(key, step, runner);
  return {
    run,
    attemptId: run.activeAttempt ?? '',
    prior,
    previousStep: prior?.currentStep ?? step,
    previousStatus: prior?.status ?? 'waiting',
    started,
    startedAt: new Date(started).toISOString(),
    stats: await visits.listStats(run.id),
  };
}

/** The wait before a visit's first event: from the end of the visit before it. Null for the first visit of a run. */
export function preparedMs(stats: StepStatEntity[], startedAt: string): number | null {
  const previous = stats.at(-1);
  return previous ? Math.max(0, Date.parse(startedAt) - Date.parse(previous.finishedAt)) : null;
}

/**
 * The wait record of a waiting end, the stop of a stopped end, or the failure of a failed end that names its code.
 * A failed state that settle kept from a later step, while this visit did not fail, keeps its own reason, as a Stop's does.
 */
function reasonOf(
  status: string,
  input: Pick<Parameters<typeof closeStep>[0], 'step' | 'outcome' | 'code' | 'limit' | 'retryAt' | 'previousReason'>,
  text: string,
  stopped: StateReason | null,
): StateReason | undefined {
  if (status === 'stopped') return stoppedEndReason(stopped, text);
  if (status === 'failed') {
    if (input.outcome !== 'failed' && input.previousReason) return input.previousReason;
    return { code: input.code ?? ERROR_CODES.STEP_FAILED, message: `${input.step} step failed: ${text}` };
  }
  if (!input.code) return undefined;
  if (status !== 'waiting') return undefined;
  return {
    code: input.code,
    message: reasonText(input.code, text),
    ...(input.limit ? { limit: input.limit } : {}),
    ...(input.retryAt ? { retryAt: input.retryAt } : {}),
  };
}

export async function closeStep(input: {
  runs: RunRepository;
  visits: VisitRepository;
  flows: FlowRepository;
  root: string;
  clock: Clock;
  run: RunEntity;
  /** The run's visits, read when the step opened: the visit that closes is added to them. */
  stats: StepStatEntity[];
  attemptId: string;
  previousStep: string;
  previousStatus: string;
  /** The reason the run stored before this step opened. */
  previousReason?: StateReason | null;
  step: StepName;
  outcome: 'ok' | 'failed' | 'stopped' | 'waiting';
  visit: VisitDraft;
  line: string;
  exitCode: number;
  moveTo?: StepName;
  code?: string;
  limit?: LimitState;
  retryAt?: string;
}): Promise<PipelineResult> {
  const phases = await input.flows.activePhases(input.run.id);
  const settled = settle(input.previousStep, input.previousStatus, input.step, input.outcome, input.moveTo, phases);
  if (input.outcome === 'failed') {
    const docs = input.visit.documents ?? (input.visit.document ? [input.visit.document] : []);
    if (!docs.some((document) => document.kind === ARTIFACTS.error.kind)) {
      docs.push({ kind: ARTIFACTS.error.kind, fileName: '', body: `${failureText(input.line)}\n` });
    }
    input.visit.documents = docs;
    input.visit.document = null;
  }
  const text = failureText(input.line);
  // A Stop stored the run's reason with who stopped it: the step's late end keeps it.
  const stored = settled.status === 'stopped' ? await input.runs.findRun(input.run.key) : null;
  writeRunState(input.run, {
    status: settled.status,
    currentStep: settled.currentStep,
    reason: reasonOf(settled.status, input, text, stored ? storedState(stored).reason : null),
    at: input.clock.iso(),
  });
  await barrier('before-finalize');
  const stat = await input.visits.finalize(input.attemptId, input.run, input.visit);
  if (stat && !input.stats.some((item) => item.id === stat.id)) input.stats.push(stat);
  await barrier('after-finalize');
  input.runs.notify(input.run.key);

  return { exitCode: input.exitCode, message: input.line };
}
