import type { CodeHost } from '../../../integrations/code-host/code-host';
import { isHostOutage } from '../../../core/errors/swarmloop-error';
import { checkTrace, appChecks, runRows, type Failure, type RunRow, type Seen } from '../report/report';
import { haltSignal } from '../../../core/runtime/halt-scope';

/** The runs of a red pipeline that the host can still act on. */
export function finishedRuns(seen: Seen[]): RunRow[] {
  return runRows(seen, (status) => status === 'failed' || status === 'canceled');
}

/** What the host says about runs that did not run, as one text. A read that fails adds nothing. */
export async function readNotes(host: CodeHost, runs: RunRow[]): Promise<string> {
  const notes: string[] = [];
  for (const item of runs) {
    try {
      const read = await host.readRunNotes(item.project, item.id);
      notes.push(read.notes);
    } catch {
      haltSignal()?.throwIfAborted();
      // A read that fails adds nothing.
    }
  }
  return notes.filter(Boolean).join(' ');
}

/** The jobs whose status is in `counted`, with their logs, or why a log could not be read. */
export async function readFailures(seen: Seen[], host: CodeHost, counted: string[]): Promise<Failure[]> {
  const wanted = finishedRuns(seen).flatMap((item) =>
    item.jobs
      .filter((job) => counted.includes(job.status) && !job.allowFailure)
      .map((job) => ({ project: item.project, pipelineId: item.id, url: item.url, job })),
  );
  const loaded = await Promise.all(
    wanted.map(async (item) => {
      try {
        const trace = await host.readJobTrace(item.project, item.job.id);
        return { item, trace: trace.trace };
      } catch (error) {
        haltSignal()?.throwIfAborted();
        if (isHostOutage(error)) {
          throw error;
        }
        const message = error instanceof Error ? error.message : 'pipeline failed';
        return { item, trace: '', unavailable: message };
      }
    }),
  );
  const failures: Failure[] = [];
  for (const row of loaded) {
    failures.push({
      project: row.item.project,
      pipelineId: row.item.pipelineId,
      name: row.item.job.name,
      stage: row.item.job.stage,
      url: row.item.url,
      trace: row.trace,
      ...(row.unavailable === undefined ? {} : { unavailable: row.unavailable }),
    });
  }
  const checks = seen.flatMap((item) =>
    appChecks(item, counted).map((check): Failure => ({
      project: item.project,
      pipelineId: check.id,
      name: [check.app, check.name].filter(Boolean).join(' / '),
      stage: '',
      url: check.url,
      trace: checkTrace(check),
      check: true,
    })),
  );
  return [...failures, ...checks];
}
