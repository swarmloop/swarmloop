import type { PhaseTimes } from '../../../core/output/phase-times';
import type { Clock } from '../../../core/clock';
import type { RunBacklog } from '../../../contract/backlog/backlog';
import type { Subtask } from '../../../contract/steps/subtask';
import type { BacklogRepository } from '../../../history/backlog/backlog.repository';
import type { CommandRepository } from '../../../history/commands/command.repository';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { ListedRun } from '../../../history/runs/reads/listed-runs';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { PipelineService } from '../../../pipeline/pipeline.service';
import { listPlans } from '../../run-view/list-state';
import { ownStates, type OwnState } from '../../run-view/own-state';
import { requirementBodies } from '../../run-view/run-title';
import { stepProgress } from '../run-list-figures';
import type { StepProgress } from '../../../contract/views/run-progress';
import type { RowPart } from './change-parts';

/** What the assembly reads its facts from. */
export interface AssemblyDeps {
  runs: Pick<RunRepository, 'latestStepStatuses'>;
  documents: DocumentRepository;
  commands: CommandRepository;
  backlogs: BacklogRepository;
  pipeline: PipelineService;
  clock: Clock;
}

/** What is read from the database for one run, and the claim its state was worked out with. */
export interface KeptRun {
  run: ListedRun;
  durationMs: number;
  requirements: string | undefined;
  /** The tasks of its latest plan; only a run that can hold a plan has them. */
  plan: Subtask[] | undefined;
  own: OwnState;
  label: RunBacklog | undefined;
  /** What the run cost: its kept spent_usd. */
  usd: number;
  claimed: boolean;
  /** The bar of its steps, counted from their stored statuses. */
  steps: StepProgress;
}

/** Whether a run can hold a plan: a parent, and every run that is not done. */
export function holdsPlan(run: ListedRun, hasChildren: boolean): boolean {
  return run.status !== 'done' || hasChildren;
}

/**
 * Reads the parts of the kept facts that `parts` names, for these runs, with one batched read each. The result is
 * what to set on each run's kept entry; a part not named is not read and not in it.
 */
export async function readParts(
  deps: AssemblyDeps,
  runs: ListedRun[],
  parts: ReadonlySet<RowPart>,
  childrenOf: Map<number, ListedRun[]>,
  phases: PhaseTimes,
): Promise<Map<string, Partial<KeptRun>>> {
  const patches = new Map<string, Partial<KeptRun>>(runs.map((run) => [run.key, {}]));
  const set = (run: ListedRun, patch: Partial<KeptRun>): void => {
    Object.assign(patches.get(run.key) as Partial<KeptRun>, patch);
  };
  const claimed = new Map(runs.map((run) => [run.key, deps.pipeline.claimed(run.key)]));

  if (parts.has('plan') || parts.has('requirements')) {
    await phases.time('documents', async () => {
      if (parts.has('plan')) {
        const plans = await listPlans(deps.documents, runs, childrenOf);
        for (const run of runs) set(run, { plan: plans.get(run.key) });
      }
      if (parts.has('requirements')) {
        const bodies = await requirementBodies(deps.documents, runs);
        for (const run of runs) set(run, { requirements: bodies.get(run.id) });
      }
    });
  }

  if (parts.has('duration')) {
    for (const run of runs) set(run, { durationMs: run.activeMs });
  }
  if (parts.has('figures')) {
    for (const run of runs) set(run, { usd: run.spentUsd });
  }

  if (parts.has('steps')) {
    const statuses = await deps.runs.latestStepStatuses(runs.map((run) => run.id));
    for (const run of runs) set(run, { steps: stepProgress(statuses.get(run.id) ?? new Map()) });
  }

  if (parts.has('state') || parts.has('label')) {
    await phases.time('states', async () => {
      if (parts.has('state')) {
        const states = await ownStates({ commands: deps.commands }, runs, (key) => claimed.get(key) ?? false);
        for (const run of runs) set(run, { own: states.get(run.key), claimed: claimed.get(run.key) });
      }
      if (parts.has('label')) {
        const labels = await deps.backlogs.labelsFor(runs.map((run) => run.key));
        for (const run of runs) set(run, { label: labels.get(run.key) });
      }
    });
  }
  return patches;
}
