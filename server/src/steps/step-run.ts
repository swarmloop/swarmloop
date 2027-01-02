import { REASON, type LimitState, type StateReason } from '../contract/states/run-state';
import type { RunEntity, StepStatEntity } from '../history/entities';
import type { FlowRepository } from '../history/documents/flow.repository';
import { storedState, writeRunState } from '../history/run-state';
import type { RunRepository } from '../history/runs/run.repository';
import type { VisitRepository } from '../history/visits/visit.repository';
import type { VisitDraft } from '../history/visits/visit';
import { barrier } from '../core/runtime/barrier';
import type { PipelineResult } from '../core/errors/pipeline-result';
import { returnedStatus, settle } from '../core/errors/pipeline-result';
import type { HaltedRuns } from '../core/errors/halted-runs';
import type { StepName } from '../contract/steps/steps';
import type { Clock } from '../core/clock';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { ARTIFACTS } from './contract/artifacts';
import { stoppedEndReason, stoppedReason } from './step-error-end';
import { reasonText } from './contract/route';
import { resultLine } from '../contract/reasons/event-text';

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

type HaltOf = ReturnType<HaltedRuns['haltOf']>;

/**
 * The wait record of a waiting end, or the failure of a failed end that names its code.
 * A failed state that settle kept from a later step, while this visit did not fail, keeps its own reason, as a Stop's does.
 */
function reasonOf(
  status: string,
  input: Pick<Parameters<typeof closeStep>[0], 'step' | 'outcome' | 'code' | 'limit' | 'retryAt' | 'previousReason'>,
  text: string,
): StateReason | undefined {
  if (status === 'failed') {
    if (input.outcome !== 'failed' && input.previousReason) return input.previousReason;
    return { code: input.code ?? ERROR_CODES.STEP_FAILED, message: resultLine(`${input.step} step failed: ${text}`) };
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

/**
 * The Stop record a stopped end keeps. A halt with a Stop is one, built by `stoppedReason`; otherwise the STOPPED reason
 * the run already stores, which is the row's, or the reason a later step's stop kept when settle did not move the run.
 */
async function stopRecordOf(
  input: Pick<Parameters<typeof closeStep>[0], 'runs' | 'run' | 'step' | 'previousReason' | 'halt'>,
  currentStep: string,
): Promise<StateReason | null> {
  if (input.halt?.stop) return stoppedReason(input.halt.stop.by);
  const row = await input.runs.findRun(input.run.key);
  const kept = currentStep !== input.step ? input.previousReason : row ? storedState(row).reason : null;
  return kept?.code === REASON.stopped ? kept : null;
}

/**
 * The reason a done end stores. A later close of a done run keeps the reason it stored, so a flag or a skip survives it.
 * A top-level run with no merge request, or whose flow has no CI phase, has no request for the merge watch to read: it
 * waits unwatched, so it is done and not active.
 */
function doneReasonOf(
  input: Pick<Parameters<typeof closeStep>[0], 'run' | 'previousStatus' | 'previousReason' | 'noMergeRequest'>,
  phases: readonly string[],
): StateReason | undefined {
  if (input.previousStatus === 'done') return input.previousReason ?? undefined;
  if (input.run.parentRunId) return undefined;
  if (!input.noMergeRequest && phases.includes('ci')) return undefined;
  return { code: REASON.readyToMerge, message: 'Ready to merge', unwatched: true };
}

/**
 * The status and reason a step's end stores. A stopped end stores STOPPED only with a Stop's record; without one, the run
 * waits at its step with no reason.
 */
function stateOf(
  status: string,
  input: Parameters<typeof reasonOf>[1],
  text: string,
  stop: StateReason | null,
): { status: string; reason: StateReason | undefined } {
  if (status !== 'stopped') return { status, reason: reasonOf(status, input, text) };
  return stop ? { status, reason: stoppedEndReason(stop) } : { status: 'waiting', reason: undefined };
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
  /** The halt of the run when the step closes: a halt with a Stop is the only thing that stores a stopped end. */
  halt?: HaltOf;
  step: StepName;
  outcome: 'ok' | 'failed' | 'stopped' | 'waiting';
  visit: VisitDraft;
  line: string;
  exitCode: number;
  moveTo?: StepName;
  code?: string;
  limit?: LimitState;
  retryAt?: string;
  noMergeRequest?: true;
}): Promise<PipelineResult> {
  const phases = await input.flows.activePhases(input.run.id);
  const settled = settle(input.previousStep, input.previousStatus, input.step, input.outcome, input.moveTo, phases);
  if (input.outcome === 'failed') {
    const docs = input.visit.documents ?? (input.visit.document ? [input.visit.document] : []);
    const whole = failureText(input.line);
    const written = docs.find((document) => document.kind === ARTIFACTS.error.kind);
    if (!written) {
      docs.push({ kind: ARTIFACTS.error.kind, fileName: '', body: `${whole}\n` });
    } else if (!written.body.includes(whole)) {
      // The reason keeps one line, so the whole of the end stays in the step's own error document.
      written.body = `${written.body.trimEnd()}\n\n${whole}\n`;
    }
    input.visit.documents = docs;
    input.visit.document = null;
  }
  const text = failureText(input.line);
  const stop = settled.status === 'stopped' ? await stopRecordOf(input, settled.currentStep) : null;
  const state =
    settled.status === 'done'
      ? { status: 'done', reason: doneReasonOf(input, phases) }
      : stateOf(settled.status, input, text, stop);
  writeRunState(input.run, {
    status: state.status,
    currentStep: settled.currentStep,
    reason: state.reason,
    at: input.clock.iso(),
  });
  await barrier('before-finalize');
  // A visit that sent work back is stored as returned; one that only waits stays waiting.
  const visit = { ...input.visit, status: returnedStatus(input.visit.status, input.outcome, input.moveTo) };
  const stat = await input.visits.finalize(input.attemptId, input.run, visit);
  if (stat && !input.stats.some((item) => item.id === stat.id)) input.stats.push(stat);
  await barrier('after-finalize');
  input.runs.notify(input.run.key);

  return { exitCode: input.exitCode, message: input.line };
}
