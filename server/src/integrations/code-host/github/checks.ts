import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { newestPerWorkflow } from '../calls/check-status';
import type { CheckAnnotation, PipelineCheck, PipelineJob } from '../code-host';

export interface GithubRun {
  id?: number;
  name?: string;
  workflow_id?: number;
  run_number?: number;
  run_attempt?: number;
  event?: string;
  head_sha?: string;
  status?: string;
  conclusion?: string | null;
  html_url?: string;
  check_suite_id?: number;
  message?: string;
}

interface GithubCheckRun extends GithubRun {
  app?: { name?: string; slug?: string };
  check_suite?: { id?: number };
  started_at?: string | null;
  completed_at?: string | null;
  output?: { summary?: string | null };
}

interface GithubStatus {
  id?: number;
  state?: string;
  context?: string;
  description?: string | null;
  target_url?: string | null;
  creator?: { login?: string };
}

interface GithubAnnotation {
  path?: string;
  start_line?: number;
  annotation_level?: string;
  title?: string | null;
  message?: string;
}

type Read = (url: string) => Promise<unknown>;

const MAX_PAGES = 50;

/** The events of a branch's own runs; a tag, a schedule or a dynamic run is no run of the branch. */
const BRANCH_EVENTS = ['push', 'pull_request', 'pull_request_target'];

/** Apps whose check runs are shown with the branch's checks but never make it red or pending when they are in no counted run. */
const UNCOUNTED_APPS = ['github-actions', 'github-advanced-security'];

export function checkStatus(row: GithubRun): PipelineCheck['status'] {
  if (row.status !== 'completed') {
    return 'running';
  }
  if (row.conclusion === 'success' || row.conclusion === 'neutral') {
    return 'success';
  }
  if (row.conclusion === 'cancelled') {
    return 'canceled';
  }
  if (row.conclusion === 'skipped') {
    return 'skipped';
  }
  return row.conclusion === 'action_required' ? 'manual' : 'failed';
}

/** The branch's own runs of one commit, the newest of each workflow and event (a push run and a pull request run of one workflow are both the branch's): those of `sha`, or of the newest run's commit when there is no sha. */
export function runsOf(body: unknown, sha: string): GithubRun[] {
  const rows = (body as { workflow_runs?: unknown } | null)?.workflow_runs;
  if (!Array.isArray(rows)) {
    throw new SwarmloopError('github pipeline failed');
  }
  const runs = (rows as (GithubRun | null)[]).filter(
    (run): run is GithubRun => Boolean(run?.id) && BRANCH_EVENTS.includes(run?.event ?? ''),
  );
  const head = sha || runs[0]?.head_sha;
  const ofHead = runs.filter((run) => !head || run.head_sha === head);
  return newestPerWorkflow(
    ofHead,
    (run) => `${run.workflow_id ?? run.name ?? ''}/${run.event}`,
    (run) => run.run_number ?? run.id ?? 0,
  );
}

/** Every page of a list; a short page is the last one. */
async function readPages(
  read: Read,
  url: string,
  size: number,
  rowsOf: (body: unknown) => unknown[],
): Promise<unknown[]> {
  const rows: unknown[] = [];
  const joiner = url.includes('?') ? '&' : '?';
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const batch = rowsOf(await read(`${url}${joiner}per_page=${size}&page=${page}`));
    rows.push(...batch);
    if (batch.length < size) {
      break;
    }
  }
  return rows;
}

function listOf(key: string): (body: unknown) => unknown[] {
  return (body) => {
    const rows = (body as Record<string, unknown> | null)?.[key];
    return Array.isArray(rows) ? (rows as unknown[]) : [];
  };
}

function checkRun(row: GithubCheckRun, runs: GithubRun[]): PipelineCheck {
  const workflow = runs.find((run) => run.check_suite_id !== undefined && run.check_suite_id === row.check_suite?.id);
  const started = Date.parse(row.started_at ?? '');
  const ended = Date.parse(row.completed_at ?? '');
  return {
    id: row.id ?? 0,
    name: workflow ? `${workflow.name ?? 'workflow'} / ${row.name ?? ''}` : (row.name ?? ''),
    app: row.app?.name ?? '',
    status: checkStatus(row),
    durationMs: ended >= started ? ended - started : 0,
    url: row.html_url ?? '',
    summary: '',
    annotations: [],
    workflow: workflow !== undefined,
    counts: workflow !== undefined || !UNCOUNTED_APPS.includes(row.app?.slug ?? ''),
    ...(workflow && runs.length === 1 ? { jobName: row.name ?? '' } : {}),
  };
}

function commitStatus(row: GithubStatus): PipelineCheck {
  const failed = row.state === 'failure' || row.state === 'error';
  return {
    id: row.id ?? 0,
    name: row.context ?? '',
    app: row.creator?.login ?? 'commit status',
    status: failed ? 'failed' : row.state === 'success' ? 'success' : 'running',
    durationMs: 0,
    url: row.target_url ?? '',
    summary: failed ? (row.description ?? '') : '',
    annotations: [],
    workflow: false,
    counts: true,
  };
}

async function annotated(read: Read, repo: string, check: PipelineCheck, summary: string): Promise<PipelineCheck> {
  const rows = await readPages(read, `${repo}/check-runs/${check.id}/annotations`, 50, (body) =>
    Array.isArray(body) ? (body as unknown[]) : [],
  );
  const annotations = (rows as GithubAnnotation[]).map((row): CheckAnnotation => ({
    path: row.path ?? '',
    line: row.start_line ?? 0,
    level: row.annotation_level ?? '',
    title: row.title ?? '',
    message: row.message ?? '',
  }));
  return { ...check, summary, annotations };
}

/** Every check run (latest per name) and commit status of `sha`; a failed app check comes with its annotations. */
export async function readChecks(read: Read, repo: string, sha: string, runs: GithubRun[]): Promise<PipelineCheck[]> {
  const commit = `${repo}/commits/${encodeURIComponent(sha)}`;
  const rows = (await readPages(
    read,
    `${commit}/check-runs?filter=latest`,
    100,
    listOf('check_runs'),
  )) as GithubCheckRun[];
  const statuses = (await readPages(read, `${commit}/status`, 100, listOf('statuses'))) as GithubStatus[];
  const checks: PipelineCheck[] = [];
  for (const row of rows) {
    const check = checkRun(row, runs);
    const failed = !check.workflow && check.status === 'failed';
    checks.push(failed ? await annotated(read, repo, check, row.output?.summary ?? '') : check);
  }
  return [...checks, ...statuses.map(commitStatus)];
}

/** Whether the first parent of a commit has a check run or a commit status: CI that reports without Actions runs. */
export async function parentHasChecks(read: Read, repo: string, sha: string): Promise<boolean> {
  const commit = (await read(`${repo}/commits/${encodeURIComponent(sha)}`)) as { parents?: { sha?: string }[] } | null;
  const parent = commit?.parents?.[0]?.sha;
  return parent ? (await readChecks(read, repo, parent, [])).length > 0 : false;
}

export function listJobs(status: string, jobs: boolean): boolean {
  if (status === 'running') {
    return jobs;
  }
  return status === 'success' || status === 'failed' || status === 'canceled';
}

interface GithubStep {
  name?: string;
  number?: number;
  conclusion?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

/** The runner's own set-up step is the first step of every job. */
const SETUP_STEP_NUMBER = 1;

/** A step that runs the checkout action: it needs the host, so it is not a step of the project. */
const CHECKOUT_STEP = /\bactions\/checkout\b/;

/** A step that runs an action (`Run owner/action@ref`): the action is not the project's own command. */
const ACTION_STEP = /^Run [\w.-]+\/[\w./-]+@\S+/;

/** The step that runs an action's post part. */
const POST_RUN_STEP = /^Post Run /;

/** The runner's last step of every job. */
const COMPLETE_STEP = 'Complete job';

/** Whether a failed job failed before a step of the project ran, from the steps the host lists; undefined when it lists none. */
function failedBeforeSteps(steps: unknown): boolean | undefined {
  if (!Array.isArray(steps)) {
    return undefined;
  }
  if (steps.length === 0) {
    return true;
  }
  const first = (steps as GithubStep[]).find((step) => step.conclusion === 'failure');
  return first !== undefined && (first.number === SETUP_STEP_NUMBER || CHECKOUT_STEP.test(first.name ?? ''));
}

/** Whether a step is set-up the host or an action does, and not a command of the project. */
function isSetUpStep(step: GithubStep): boolean {
  const name = step.name ?? '';
  return (
    step.number === SETUP_STEP_NUMBER ||
    CHECKOUT_STEP.test(name) ||
    ACTION_STEP.test(name) ||
    POST_RUN_STEP.test(name) ||
    name === COMPLETE_STEP
  );
}

/** The time from `start` to `end`, never below 0; undefined when either is missing or not a time. */
function msBetween(start: string | null | undefined, end: string | null | undefined): number | undefined {
  const from = Date.parse(start ?? '');
  const to = Date.parse(end ?? '');
  return Number.isNaN(from) || Number.isNaN(to) ? undefined : Math.max(0, to - from);
}

function stepsOf(steps: GithubStep[]): NonNullable<PipelineCheck['steps']> {
  return steps.map((step) => ({
    name: step.name ?? '',
    ms: msBetween(step.started_at, step.completed_at) ?? 0,
    setUp: isSetUpStep(step),
    result: step.conclusion ?? '',
  }));
}

/** The timing a job row gives its check: the fields of `PipelineCheck` that the host fills for a job. */
export type JobTiming = Required<Pick<PipelineCheck, 'jobId'>> &
  Pick<PipelineCheck, 'queuedMs' | 'startedAt' | 'endedAt' | 'steps'>;

interface GithubJobRow {
  id?: number;
  created_at?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  steps?: unknown;
}

/** The timing of a job row, of any conclusion; null for a row with no id. */
export function jobTiming(row: unknown): JobTiming | null {
  const job = row as GithubJobRow | null;
  if (!job?.id) {
    return null;
  }
  const queuedMs = msBetween(job.created_at, job.started_at);
  return {
    jobId: job.id,
    ...(queuedMs === undefined ? {} : { queuedMs }),
    ...(job.started_at ? { startedAt: job.started_at } : {}),
    ...(job.completed_at ? { endedAt: job.completed_at } : {}),
    ...(Array.isArray(job.steps) ? { steps: stepsOf(job.steps as GithubStep[]) } : {}),
  };
}

/** The checks with each job's timing put on the check of the job (a check run of a workflow has the id of its job). */
export function withJobTiming(checks: PipelineCheck[], timings: JobTiming[]): PipelineCheck[] {
  return checks.map((check) => {
    const timing = check.workflow ? timings.find((candidate) => candidate.jobId === check.id) : undefined;
    return timing ? { ...check, ...timing } : check;
  });
}

export function asJob(row: unknown): PipelineJob | null {
  const job = row as {
    id?: number;
    name?: string;
    conclusion?: string | null;
    status?: string;
    steps?: unknown;
  } | null;
  if (!job?.id) {
    return null;
  }
  const done: Record<string, string> = {
    failure: 'failed',
    timed_out: 'timed_out',
    cancelled: 'canceled',
    startup_failure: 'startup_failure',
  };
  const finished = job.conclusion ? done[job.conclusion] : undefined;
  if (finished) {
    const before = finished === 'failed' ? failedBeforeSteps(job.steps) : undefined;
    return {
      id: job.id,
      name: job.name ?? String(job.id),
      stage: '',
      status: finished,
      allowFailure: false,
      ...(before === undefined ? {} : { failedBeforeSteps: before }),
    };
  }
  if (job.status && job.status !== 'completed') {
    return { id: job.id, name: job.name ?? String(job.id), stage: '', status: job.status, allowFailure: false };
  }
  return null;
}
