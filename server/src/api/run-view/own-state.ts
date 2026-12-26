import type { RunRow } from '../../history/runs/reads/listed-runs';
import type { CommandRepository } from '../../history/commands/command.repository';
import type { CommandEntity } from '../../history/entities';
import type { RunSummary } from '../../contract/api';
import { liveState } from '../../history/run-state';

export type OwnState = Pick<RunSummary, 'state' | 'stateReason' | 'outcome'>;

/** What the state of a run is read from: the pending commands. */
export interface StateSources {
  commands: Pick<CommandRepository, 'queuedRunIds'>;
}

/**
 * The pending commands read once for a run and its subtasks' runs, answering as the reads of one run's state ask for them:
 * a run's own commands, and which runs have one other than a stop.
 */
export function heldCommands(
  pending: ReadonlyMap<number, CommandEntity[]>,
): Pick<CommandRepository, 'pending' | 'queuedRunIds'> {
  return {
    pending: (runId) => Promise.resolve(pending.get(runId) ?? []),
    queuedRunIds: (runIds) =>
      Promise.resolve(
        new Set(runIds.filter((runId) => (pending.get(runId) ?? []).some((command) => command.type !== 'stop'))),
      ),
  };
}

/** The run as the run page shows it: a run the pipeline holds that is not done reads as running. */
export function shownRun<Row extends RunRow>(run: Row, claimed: (key: string) => boolean): Row {
  if (!claimed(run.key) || run.status === 'done') return run;
  return run.status === 'running' ? run : { ...run, status: 'running', state: 'working', stateReason: null };
}

/** The state of each of the runs as the run page shows it, by run key. The list and the tasks of a run page read it the same way. */
export async function ownStates(
  { commands }: StateSources,
  runs: RunRow[],
  claimed: (key: string) => boolean,
): Promise<Map<string, OwnState>> {
  const queued = await commands.queuedRunIds(runs.map((run) => run.id));
  const states = new Map<string, OwnState>();
  for (const run of runs) {
    const { state, reason, outcome } = liveState(shownRun(run, claimed), { queued: queued.has(run.id) });
    states.set(run.key, { state, stateReason: reason, outcome });
  }
  return states;
}
