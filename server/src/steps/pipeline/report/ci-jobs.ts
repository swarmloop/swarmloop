import type { CiJobEntity } from '../../../history/checks-figures/ci-job.entity';
import type { CiJobRepository } from '../../../history/checks-figures/ci-job.repository';
import type { StepContext } from '../../step-core';
import { projectRepos, type ChangedDeps } from './changed-files';
import { ciJobsOf } from './ci-job-list';
import type { Seen } from './report';

/** What keeping the jobs of a finished CI needs of the run: its id, the time of the read and the repository folder of a project. */
export interface CiJobsRun {
  id: number;
  at: string;
  /** The run's repository folder whose origin is `project`; null when the run has none. */
  repositoryOf(project: string): Promise<string | null>;
}

/** The run's id, the time of the read and its repository lookup, which reads a project's folder once however often it is asked. */
export function ciJobsRun(changes: ChangedDeps, ctx: StepContext): CiJobsRun {
  const folders = new Map<string, Promise<string | null>>();
  return {
    id: ctx.opened.run.id,
    at: ctx.clock.iso(),
    repositoryOf: (project) => {
      const held = folders.get(project) ?? projectRepos(changes, ctx, project).then((names) => names[0] ?? null);
      folders.set(project, held);
      return held;
    },
  };
}

/** The attempt of the commit's CI the record shows: the highest attempt of its runs, or null where the host gives none. */
function attemptOf(item: Seen): number | null {
  const attempts = item.runs.flatMap((run) => run.attempt ?? []);
  return attempts.length > 0 ? Math.max(...attempts) : null;
}

/**
 * Keeps each finished job of the CI the step read, once per run, project and job id.
 * A record with no pipeline, or of a project the run has no repository for, keeps nothing.
 */
export async function keepCiJobs(repo: CiJobRepository, run: CiJobsRun, seen: Seen[]): Promise<void> {
  const rows: Omit<CiJobEntity, 'id'>[] = [];
  for (const item of seen) {
    const jobs = ciJobsOf(item).filter((job) => job.status !== 'running');
    if (item.id === null || jobs.length === 0) {
      continue;
    }
    const repository = await run.repositoryOf(item.project);
    if (repository === null) {
      continue;
    }
    for (const { check, jobId, name, status } of jobs) {
      rows.push({
        runId: run.id,
        repository,
        project: item.project,
        sha: item.sha,
        pipelineId: item.id,
        attempt: attemptOf(item),
        jobId,
        name,
        result: status,
        durationMs: check.durationMs,
        queuedMs: check.queuedMs ?? null,
        startedAt: check.startedAt ?? null,
        endedAt: check.endedAt ?? null,
        steps: check.steps ? JSON.stringify(check.steps) : null,
        createdAt: run.at,
      });
    }
  }
  await repo.keep(rows);
}
