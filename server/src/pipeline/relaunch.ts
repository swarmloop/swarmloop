import type { RelaunchView } from '../contract/commands/relaunch';
import { PHASE_STEPS } from '../contract/steps/steps';
import type { DocumentEntity, FlowEntity, RunEntity, StepStatEntity } from '../history/entities';
import type { FlowRepository } from '../history/documents/flow.repository';
import {
  awaitsRelaunch,
  finishedAfter,
  phasesOf,
  rebaseStepsOf,
  type RebaseRow,
} from '../history/documents/rebase-steps';
import type { VisitRepository } from '../history/visits/visit.repository';
import { ARTIFACTS } from '../steps/contract/artifacts';
import { handoffSection } from '../steps/shared/visits/handoff';

/** What a visit says of when its step ran. */
type StepRan = Pick<StepStatEntity, 'step' | 'finishedAt'>;

/** One version of the run's handoff document. */
type HandoffVersion = Pick<DocumentEntity, 'body' | 'createdAt'>;

/** True once the step has a visit that finished after `at`. */
const ranSince = (step: string, at: string, stats: readonly StepRan[]): boolean =>
  stats.some((stat) => stat.step === step && finishedAfter(stat, at));

/** The reason in words: the subtask's own note from the handoff, else where the run was rebased onto. */
function reasonOf(isSubtask: boolean, note: string): string {
  const words = note || (isSubtask ? 'rebased onto the epic' : 'rebased onto main');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The `rebase` note of the newest handoff version made before `before`, or the newest of all when `before` is null. */
function noteBefore(handoffs: readonly HandoffVersion[], before: string | null): string {
  const version = [...handoffs].reverse().find((item) => before === null || item.createdAt < before);
  return version ? handoffSection(version.body, 'rebase') : '';
}

/** The relaunches of the run's rebase rows, oldest first, each with its reason and whether its steps have run since. */
function viewsOf(
  run: Pick<RunEntity, 'parentRunId' | 'status'>,
  rows: readonly RebaseRow[],
  stats: readonly StepRan[],
  handoffs: readonly HandoffVersion[],
): RelaunchView[] {
  return rows.map((row, index) => {
    const { steps } = rebaseStepsOf(row);
    const phases = phasesOf(row).filter((phase) => PHASE_STEPS[phase].some((step) => steps.includes(step)));
    return {
      at: row.createdAt,
      reason: reasonOf(typeof run.parentRunId === 'number', noteBefore(handoffs, rows[index + 1]?.createdAt ?? null)),
      phases,
      steps,
      open:
        index === rows.length - 1 &&
        run.status !== 'done' &&
        !steps.every((step) => ranSince(step, row.createdAt, stats)),
    };
  });
}

/** The relaunches a rebase made of the run, from its flow rows, stats and documents; oldest first. */
export function relaunchViews(
  run: Pick<RunEntity, 'parentRunId' | 'status'>,
  flows: readonly (RebaseRow & Pick<FlowEntity, 'cause'>)[],
  stats: readonly StepRan[],
  documents: readonly (HandoffVersion & Pick<DocumentEntity, 'kind'>)[],
): RelaunchView[] {
  const handoffs = documents.filter((document) => document.kind === ARTIFACTS.handoff.kind);
  return viewsOf(
    run,
    flows.filter((row) => row.cause === 'rebase'),
    stats,
    handoffs,
  );
}

/** The steps the run's latest relaunch still has to run on the new head, by the one rule; undefined when none is left. */
function stepsToRun(rows: readonly RebaseRow[], stats: readonly StepRan[]): string[] | undefined {
  const row = rows.at(-1);
  if (row === undefined) return undefined;
  const relaunch = rebaseStepsOf(row);
  const newest = new Map<string, StepRan>();
  for (const stat of stats) {
    const seen = newest.get(stat.step);
    if (seen === undefined || stat.finishedAt > seen.finishedAt) newest.set(stat.step, stat);
  }
  const left = relaunch.steps.filter((step) => awaitsRelaunch(step, newest.get(step), relaunch));
  return left.length > 0 ? left : undefined;
}

/**
 * The steps each run's open relaunch still has to run, by run id, for the runs that have one: the relaunch rows of all
 * the runs in one read, and the finish times only of the runs that have such a row, in one read.
 */
export async function relaunchSteps(
  flows: Pick<FlowRepository, 'listRebases'>,
  visits: Pick<VisitRepository, 'finishesOf'>,
  runIds: number[],
): Promise<Map<number, string[]>> {
  const steps = new Map<number, string[]>();
  const rebases = await flows.listRebases(runIds);
  const finishes = await visits.finishesOf([...rebases.keys()]);
  for (const [runId, rows] of rebases) {
    const left = stepsToRun(rows, finishes.get(runId) ?? []);
    if (left) steps.set(runId, left);
  }
  return steps;
}
