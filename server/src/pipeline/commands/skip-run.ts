import { REASON } from '../../contract/states/run-state';
import type { RunEntity } from '../../history/entities';
import type { RunRepository } from '../../history/runs/run.repository';
import { storedState, writeRunState } from '../../history/run-state';
import type { Hold } from '../lifecycle/interrupt/holds';
import type { Interrupted } from '../lifecycle/interrupt/running';
import { closeOpenQuestions, type SkippedQuestionDeps } from '../planner/skipped-questions';

/** What a skip does to the run of a task: it interrupts the run's step and supersedes the run's accepted commands. */
export interface SkipControls {
  /** Waits for the run's drive to leave and holds the run; resolves `stopped` when a Stop overtakes the wait. */
  interrupt(key: string): Promise<Interrupted>;
  /** Supersedes the accepted commands of the run. */
  supersede(runId: number): Promise<void>;
}

/**
 * Ends the run of a skipped task as skipped. It interrupts the run's step and waits for it to leave, supersedes the run's
 * accepted commands, closes its open questions with `reason` (its epic's copy of them included), and writes `done` with
 * `reason`, so a restart does not relaunch it. A run that already reads `skipped` only has its questions closed, with the
 * reason stored with its skip, so a retry finishes the close in the skip's own words. Null when the run already read
 * `skipped`. `stopped` when a Stop overtakes the wait or reached the run first: nothing is skipped and nothing is written.
 * Otherwise the run as written.
 */
export async function skipRun(
  deps: SkippedQuestionDeps & { runs: RunRepository },
  controls: SkipControls,
  child: RunEntity,
  reason: string,
): Promise<RunEntity | 'stopped' | null> {
  const stored = storedState(child);
  if (stored.outcome === 'skipped') {
    const kept = stored.reason?.message ?? reason;
    await closeOpenQuestions(deps, child, kept);
    return null;
  }
  const interrupted = await controls.interrupt(child.key);
  if (interrupted.kind === 'stopped') return 'stopped';
  const { hold } = interrupted;
  try {
    if (hold.stopped()) return 'stopped';
    await controls.supersede(child.id);
    await closeOpenQuestions(deps, child, reason);
    return await writeSkipped(deps.runs, child, hold, reason);
  } finally {
    hold.release();
  }
}

/** Writes `done` with the skip's reason, unless a Stop reached the run first: the check and the write are one step. */
async function writeSkipped(
  runs: RunRepository,
  child: RunEntity,
  hold: Hold,
  reason: string,
): Promise<RunEntity | 'stopped'> {
  let overtaken = false;
  const row = await runs.change(child.key, (stopped) => {
    if (hold.stopped()) {
      overtaken = true;
      return;
    }
    writeRunState(stopped, { status: 'done', reason: { code: REASON.skipped, message: reason } });
    stopped.stepStartedAt = null;
  });
  return overtaken ? 'stopped' : row;
}
