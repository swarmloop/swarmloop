import type { AttemptCheck } from '../../../contract/steps/step-events';
import type { PipelineCheck, PipelineJob, PipelineRef, PipelineRun } from '../../../integrations/code-host/code-host';
import { basename } from 'path';
import { git } from '../../../git/git';
import { git as quietGit, requireTree } from '../../../git/worktree-tree';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { remoteProject } from '../../merge-request/record';
import type { StartedAttempt } from '../../shared/ci-outage/rerun-jobs';
import { appChecksIn, ciCause, didNotRun, type CiCause } from '../../shared/ci-outage/outage-cause';

export interface Seen {
  project: string;
  id: number | null;
  sha: string;
  url: string;
  status: string;
  jobs: PipelineJob[];
  runs: PipelineRun[];
  checks: PipelineCheck[];
}

/** A workflow run or pipeline that the host can act on. */
export interface RunRow extends PipelineRun {
  project: string;
}

export interface Failure {
  project: string;
  pipelineId: number;
  name: string;
  stage: string;
  url: string;
  trace: string;
  /** Why the log of this job could not be read; then `trace` is empty. */
  unavailable?: string;
  /** The text of a check that no workflow ran: it is not a job log, so it is kept whole. */
  check?: true;
  /** The container path of the saved whole trace of this job. */
  log?: string;
}

export function renderNone(seen: Seen[]): string {
  const lines = ['result: none', 'nothing started'];
  for (const item of seen) {
    lines.push(`project: ${item.project}`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderPass(seen: Seen[], warnings: string[]): string {
  const lines = ['result: pass'];
  for (const item of seen) {
    lines.push(`project: ${item.project}`);
    if (item.id) {
      lines.push(`pipeline: ${item.id}`);
    }
    if (item.sha) {
      lines.push(`sha: ${item.sha}`);
    }
  }
  lines.push(...warnings.map((warning) => `warning: ${warning}`));
  return `${lines.join('\n')}\n`;
}

export function cancelErrorNote(running: RunRow[], errors: string[]): string {
  const lines = ['result: fail'];
  for (const item of running) {
    lines.push(`project: ${item.project}`, `pipeline: ${item.id}`);
    if (item.url) {
      lines.push(`url: ${item.url}`);
    }
    const names = item.jobs.map((job) => job.name).filter((name) => name !== '');
    lines.push(...(names.length > 0 ? names.map((name) => `job: ${name}`) : ['job: running']));
  }
  lines.push(...errors.map((error) => `cancel: ${error}`));
  return lines.join('\n');
}

export function parsePipelineRefs(body: string): PipelineRef[] {
  const records: PipelineRef[] = [];
  let project = '';
  let ref = '';
  let sha = '';
  const flush = (): void => {
    if (project && ref) {
      records.push({ project, ref, sha });
    }
    project = '';
    ref = '';
    sha = '';
  };
  for (const line of body.split('\n')) {
    if (line.startsWith('project: ')) {
      if (project || ref) {
        flush();
      }
      project = line.slice('project: '.length).trim();
    } else if (line.startsWith('ref: ')) {
      ref = line.slice('ref: '.length).trim();
    } else if (line.startsWith('sha: ')) {
      sha = line.slice('sha: '.length).trim();
    }
  }
  flush();
  return records;
}

/** The pipeline_ref lines that name the attempts a re-run request started, one `rerun: <project> <run id> <attempt>` each. */
export function renderStartedAttempts(started: StartedAttempt[]): string {
  return started.map((item) => `rerun: ${item.project} ${item.id} ${item.attempt}\n`).join('');
}

/** The attempts a re-run request started, as a pipeline_ref body names them. Other lines are not read. */
export function parseStartedAttempts(body: string): StartedAttempt[] {
  const started: StartedAttempt[] = [];
  for (const line of body.split('\n')) {
    const [word, project, id, attempt] = line.trim().split(' ');
    if (word === 'rerun:' && project && Number.isInteger(Number(id)) && Number.isInteger(Number(attempt))) {
      started.push({ project, id: Number(id), attempt: Number(attempt) });
    }
  }
  return started;
}

/** A pipeline_ref body without its started-attempt lines: the refs and commits CI judged, whatever re-runs asked for them. */
export function withoutStartedAttempts(body: string): string {
  return body
    .split('\n')
    .filter((line) => !line.startsWith('rerun: '))
    .join('\n');
}

function safeProject(origin: string): string | null {
  try {
    return remoteProject(origin).project;
  } catch {
    return null;
  }
}

/** The lookup of the origin stored with a checkout. */
export interface StoredOrigins {
  originOf(repo: string): Promise<string | null>;
}

/** The project of a checkout's stored origin, or null when the checkout has none. */
export async function originProject(origins: StoredOrigins, repo: string): Promise<string | null> {
  const origin = await origins.originOf(repo);
  return origin ? safeProject(origin) : null;
}

/** One `<repo> <ci sha> -> <head>` line per repo whose HEAD is not the commit CI ran on. Empty when nothing is stale. */
export async function staleRepos(
  refBody: string | null,
  mounts: SandboxMount[],
  origins: StoredOrigins,
): Promise<string[]> {
  const records = parsePipelineRefs(refBody ?? '');
  const lines: string[] = [];
  for (const mount of mounts) {
    const project = await originProject(origins, basename(mount.hostPath));
    const sha = records.find((record) => record.project === project)?.sha;
    if (!project || !sha) {
      continue;
    }
    const head = await git(['-C', mount.hostPath, 'rev-parse', 'HEAD']);
    if (head !== sha) {
      lines.push(`${basename(mount.hostPath)} ${sha} -> ${head}`);
    }
  }
  return lines;
}

export type InfraCode = 'CI_NOT_RUN' | 'CI_TIMEOUT';

/** The checks of a commit that no workflow ran (code scanning, an external app) and whose status is in `counted`. */
export function appChecks(item: Seen, counted: string[]): PipelineCheck[] {
  return appChecksIn(item.checks, counted);
}

/** The note of a wait that ended while app checks were still pending, or null when none were. */
export function pendingNote(seen: Seen[], minutes: number): string | null {
  const names = seen.flatMap((item) => appChecks(item, ['running']).map((check) => check.name));
  return names.length > 0 ? `${names.join(', ')} did not finish within ${minutes} minutes` : null;
}

/** Why a finished run is red: a failed job (or no job to tell), jobs that never ran, or only timed-out jobs. */
export function classify(seen: Seen[]): CiCause {
  return ciCause(
    seen.flatMap((item) => item.runs),
    seen.flatMap((item) => item.checks),
  );
}

/** The pipeline log of a run that did not run its jobs: one line with the code, then one `job:` line per job. */
export function renderInfra(code: InfraCode, seen: Seen[], notes: string): string {
  const unstarted = unstartedRuns(seen);
  if (unstarted.length > 0) {
    const lines = unstarted.map((run) => `${code}: CI host did not start run ${run.id} ${run.url}`.trim());
    return `${lines.join('\n')}\n`;
  }
  const wanted = (job: PipelineJob): boolean => (code === 'CI_TIMEOUT' ? job.status === 'timed_out' : didNotRun(job));
  const names = seen.flatMap((item) => item.runs.flatMap((run) => run.jobs.filter(wanted).map((job) => job.name)));
  const url = seen.find((item) => item.url)?.url ?? '';
  const what = code === 'CI_TIMEOUT' ? `${names.join(', ')} timed out` : `CI did not run ${names.join(', ')}`;
  const line = [`${code}: ${what}${notes ? `: ${notes}` : ''}`, url].filter(Boolean).join(' ');
  return `${[line, ...names.map((name) => `job: ${name}`)].join('\n')}\n`;
}

/** Git's answer for a commit this repository does not have. */
const UNKNOWN_REVISION = 'unknown revision';

/**
 * Whether every repo with a `pipeline_ref` record still has the tree of the commit CI ran on.
 * Null when no repo has a record, or a sha is not in this repository. Any other failed git call, or a worktree with
 * no tree, is a failure with git's text.
 */
export async function unchangedSincePipeline(
  refBody: string | null,
  mounts: SandboxMount[],
  origins: StoredOrigins,
): Promise<boolean | null> {
  const records = parsePipelineRefs(refBody ?? '');
  let compared = false;
  for (const mount of mounts) {
    const project = await originProject(origins, basename(mount.hostPath));
    const sha = records.find((record) => record.project === project)?.sha;
    if (!project || !sha) {
      continue;
    }
    const pipelineTree = await quietGit(mount.hostPath, ['rev-parse', `${sha}^{tree}`]).catch((error: unknown) => {
      if (error instanceof Error && error.message.includes(UNKNOWN_REVISION)) {
        return null;
      }
      throw error;
    });
    const current = await requireTree(mount.hostPath);
    if (pipelineTree === null) {
      return null;
    }
    compared = true;
    if (current.tree !== pipelineTree.trim()) {
      return false;
    }
  }
  return compared ? true : null;
}

/** The title of the activity that waits for CI: each watched project with its own commit. */
export function ciTitle(records: PipelineRef[]): string {
  return `Wait for CI on ${records.map((record) => `${record.project} ${record.sha?.slice(0, 7) ?? record.ref}`).join(', ')}`;
}

/** How the wait for CI came out, for its activity: `passed`, or `failed: <job>`. */
export function ciResult({ seen, verdict }: { seen: Seen[]; verdict: string }): string {
  if (verdict === 'green') {
    return 'passed';
  }
  if (verdict === 'red' && classify(seen) !== 'failed') {
    return `did not run: ${seen.find((item) => item.status === 'failed' || item.status === 'canceled')?.project ?? 'pipeline'}`;
  }
  const failed = seen.find((item) => item.status === 'failed');
  const job = failed?.jobs.find((item) => item.status === 'failed' && !item.allowFailure);
  const check = seen.flatMap((item) => appChecks(item, ['failed']))[0];
  return `failed: ${job?.name ?? check?.name ?? failed?.project ?? 'pipeline'}`;
}

/** One line for each project: its pipeline status. */
export function jobResults(seen: Seen[]): string[] {
  return seen.map((item) => `${item.project}: ${item.status}`);
}

/** The line of a run that CI skipped. */
export function stopLine(seen: Seen[]): string {
  const project = seen.find((item) => item.status === 'skipped')?.project ?? 'pipeline';
  return `${project} pipeline was skipped`;
}

export function isRunning(status: string): boolean {
  return !['none', 'success', 'failed', 'canceled', 'skipped', 'manual'].includes(status);
}

/** The runs of every project whose status passes `test`. */
export function runRows(seen: Seen[], test: (status: string) => boolean): RunRow[] {
  return seen.flatMap((item) =>
    item.runs.filter((run) => test(run.status)).map((run) => ({ ...run, project: item.project })),
  );
}

/** The pipelines that keep running after a Stop, with their link. */
export function externalWork(seen: Seen[]): string[] {
  return runRows(seen, isRunning).map((run) => `${run.project} pipeline ${run.id} ${run.url}`.trim());
}

/** The runs the host accepted but has not started: queued, and without a job. */
export function unstartedRuns(seen: Seen[]): RunRow[] {
  return runRows(seen, isRunning).filter((run) => run.queued === true && run.total === 0);
}

const RUNNING_JOB = ['in_progress', 'running'];

/** What the wait is for right now, in words; null when nothing is awaited. */
export function waitingFor(seen: Seen[]): string | null {
  const running = runRows(seen, isRunning);
  const first = running[0];
  if (first) {
    const total = running.reduce((sum, run) => sum + (run.total ?? 0), 0);
    const active = running.reduce(
      (sum, run) => sum + run.jobs.filter((job) => RUNNING_JOB.includes(job.status)).length,
      0,
    );
    return `waiting for ci run ${first.id}: ${active} of ${total} jobs running`;
  }
  const names = seen.flatMap((item) => appChecks(item, ['running']).map((check) => check.name));
  return names.length > 0 ? `waiting for check ${names.join(', ')}` : null;
}

/** `unstarted` is the end of a wait on a run the CI host never started; only the wait itself decides it. */
export type Verdict = 'green' | 'red' | 'wait' | 'manual' | 'stop' | 'absent' | 'unstarted';

export function verdictOf(seen: Seen[]): Verdict {
  const statuses = seen.map((item) => item.status);
  if (statuses.includes('failed') || statuses.includes('canceled')) {
    return 'red';
  }
  if (statuses.includes('skipped')) {
    return 'stop';
  }
  if (statuses.includes('manual')) {
    return 'manual';
  }
  const active = statuses.filter((status) => status !== 'none');
  if (active.length === 0) {
    return 'absent';
  }
  if (active.some((status) => status !== 'success')) {
    return 'wait';
  }
  return 'green';
}

/** The text of a check without a workflow: its summary, then one line per annotation. */
export function checkTrace(check: PipelineCheck): string {
  const lines = check.annotations.map(
    (note) => `${note.path}:${note.line} ${note.level} ${note.title ? `${note.title}: ` : ''}${note.message}`,
  );
  return [check.summary, ...lines].filter(Boolean).join('\n');
}

/** The checks of every project as step facts, or nothing when no host listed any. */
export function checkFacts(seen: Seen[]): { checks?: AttemptCheck[] } {
  const checks = seen.flatMap((item) =>
    item.checks.map(({ name, app, status, durationMs, url, annotations, summary, counts }) => ({
      name,
      app,
      status,
      durationMs,
      url,
      annotations,
      summary,
      counts,
    })),
  );
  return checks.length > 0 ? { checks } : {};
}
