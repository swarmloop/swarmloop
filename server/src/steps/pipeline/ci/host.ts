import type { CodeHost, PipelineCheck, PipelineJob } from '../../../integrations/code-host/code-host';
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

/** The jobs of the finished runs whose status is in `counted` and that may fail the pipeline, each with its run. */
function failedJobs(
  seen: Seen[],
  counted: string[],
): { project: string; pipelineId: number; url: string; job: PipelineJob }[] {
  return finishedRuns(seen).flatMap((item) =>
    item.jobs
      .filter((job) => counted.includes(job.status) && !job.allowFailure)
      .map((job) => ({ project: item.project, pipelineId: item.id, url: item.url, job })),
  );
}

/** The app checks whose status is in `counted`, each with the name a failure shows. */
function failedChecks(seen: Seen[], counted: string[]): { project: string; check: PipelineCheck; name: string }[] {
  return seen.flatMap((item) =>
    appChecks(item, counted).map((check) => ({
      project: item.project,
      check,
      name: [check.app, check.name].filter(Boolean).join(' / '),
    })),
  );
}

/** The names of every failed job and app check, with no log read. */
export function failedNames(seen: Seen[], counted: string[]): string[] {
  return [
    ...failedJobs(seen, counted).map((item) => item.job.name),
    ...failedChecks(seen, counted).map((item) => item.name),
  ];
}

/** The jobs whose status is in `counted`, with their logs, or why a log could not be read. */
export async function readFailures(seen: Seen[], host: CodeHost, counted: string[]): Promise<Failure[]> {
  const wanted = failedJobs(seen, counted);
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
  const checks = failedChecks(seen, counted).map(({ project, check, name }): Failure => ({
    project,
    pipelineId: check.id,
    name,
    stage: '',
    url: check.url,
    trace: checkTrace(check),
    check: true,
  }));
  return [...failures, ...checks];
}
