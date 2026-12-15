import type { PhaseTimes } from '../../../core/output/phase-times';
import type { Clock } from '../../../core/clock';
import type { AppConfig } from '../../../config/env/env';
import type { RunBacklog } from '../../../contract/backlog/backlog';
import type { Subtask } from '../../../contract/steps/subtask';
import type { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import type { BacklogRepository } from '../../../history/backlog/backlog.repository';
import type { CommandRepository } from '../../../history/commands/command.repository';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { FlowRepository } from '../../../history/documents/flow.repository';
import type { FinalFiguresStore } from '../../../history/figures/final-figures.store';
import type { ListedRun } from '../../../history/runs/reads/listed-runs';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { RunWaitEntity } from '../../../history/waits/run-wait.entity';
import type { RunWaitLog } from '../../../history/waits/run-wait.log';
import type { PipelineService } from '../../../pipeline/pipeline.service';
import { listPlans } from '../../run-view/list-state';
import { ownStates, type OwnState } from '../../run-view/own-state';
import { relaunchSteps } from '../../run-view/flow/relaunch';
import { requirementBodies } from '../../run-view/run-title';
import type { RowPart } from './change-parts';

/** What the assembly reads its facts from. */
export interface AssemblyDeps {
  runs: RunRepository;
  documents: DocumentRepository;
  commands: CommandRepository;
  backlogs: BacklogRepository;
  pipeline: PipelineService;
  clock: Clock;
  waitLog: RunWaitLog;
  flows: FlowRepository;
  visits: VisitRepository;
  config: AppConfig;
  calls: AgentCallRepository;
  figures: FinalFiguresStore;
}

/** What is read from the database for one run, and the claim its state was worked out with. */
export interface KeptRun {
  run: ListedRun;
  durationMs: number;
  requirements: string | undefined;
  /** The tasks of its latest plan; only a run that can hold a plan has them. */
  plan: Subtask[] | undefined;
  own: OwnState;
  /** The stretches the run waited in; read only while the run has not ended. */
  waits: RunWaitEntity[];
  /** The steps the run's open relaunch still has to run; read only while the run has not ended. */
  relaunch: string[] | undefined;
  label: RunBacklog | undefined;
  /** What the run's rows in the log cost; read again on each list read only while the run can still gain rows. */
  usd: number;
  claimed: boolean;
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

  const wantsFigures = parts.has('duration') || parts.has('figures');
  const stored = wantsFigures ? await phases.time('figures', () => deps.figures.of(runs)) : undefined;
  const open = runs.filter((run) => !stored?.has(run.key));

  if (parts.has('duration') || parts.has('state') || parts.has('label')) {
    await phases.time('states', async () => {
      if (parts.has('duration')) {
        const durations =
          open.length === 0 ? new Map<number, number>() : await deps.runs.durationByRun(open.map((run) => run.id));
        for (const run of runs)
          set(run, { durationMs: stored?.get(run.key)?.durationMs ?? durations.get(run.id) ?? 0 });
      }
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

  if (parts.has('waits') || parts.has('relaunch')) {
    const unended = runs.filter((run) => run.status !== 'done').map((run) => run.id);
    await phases.time('waits', async () => {
      if (parts.has('waits')) {
        const waits = await deps.waitLog.waitsOf(unended);
        for (const run of runs) set(run, { waits: waits.get(run.id) ?? [] });
      }
      if (parts.has('relaunch')) {
        const relaunches = await relaunchSteps(deps.flows, deps.visits, unended);
        for (const run of runs) set(run, { relaunch: relaunches.get(run.id) });
      }
    });
  }

  if (parts.has('figures') && stored) {
    const costs = await phases.time('spend', () => deps.calls.spendOfRuns(open.map((run) => run.key)));
    for (const run of runs) set(run, { usd: stored.get(run.key)?.usd ?? costs.get(run.key) ?? 0 });
  }
  return patches;
}
