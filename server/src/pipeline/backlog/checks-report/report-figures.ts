import { median } from '../../../eta/median';
import type {
  CheckRow,
  CiJobRow,
  ChecksReportRows,
  FinishedReportRun,
  FlakyRecorded,
  VisitRow,
} from '../../../history/checks-figures/report-inputs';
import { rendererSampleSource } from '../../../history/visits/visit';
import { flakyLines, type FlakyLine } from './flaky-list';

/** The figures of one check command over the runs of the report. Times are in milliseconds. */
export interface CheckLine {
  name: string;
  runs: number;
  medianMs: number;
  longestMs: number;
  /** The time its runs waited for a place. */
  waitMs: number;
  coresHeld: number | null;
  coresUsed: number | null;
  /** The cores held for its browser and used by the browser's renderer; null for a check with no browser. */
  browserCoresHeld: number | null;
  browserCoresUsed: number | null;
  returns: number;
  flakyPasses: number;
  /** Its own time, its wait and its returns. */
  costMs: number;
}

/** The figures of one CI job over the runs of the report. Times are in milliseconds. */
export interface JobLine {
  name: string;
  medianMs: number;
  longestMs: number;
  /** The median time of its set-up steps and of its own steps; null where the host lists no steps. */
  setUpMs: number | null;
  ownMs: number | null;
  /** The time its runs waited for a runner. */
  waitMs: number;
  returns: number;
  /** The names of the steps that failed first in its failed runs. */
  failedSteps: string[];
  rerunPasses: number;
  costMs: number;
  /** The runs in which it was the job that ended last. */
  endsLastRuns: number;
}

/** The checks report of a repository over its last finished runs, as the planner gets it. */
export interface ChecksReport {
  repository: string;
  runs: number;
  checksMedianMs: number;
  ciMedianMs: number;
  /** Ordered by cost, highest first. */
  checks: CheckLine[];
  jobs: JobLine[];
  /** The job that ends last in most runs, with its newest row. */
  lastJob: { name: string; runKey: string; project: string; jobId: number } | null;
  /** The check with the highest cost, with its newest row. */
  costliestCheck: { name: string; runKey: string; attemptId: string; commandIndex: number } | null;
  /** The figures of the report before this one. */
  previous: ReportFigures | null;
  /** The slug of the tuning task merged between the two reports. */
  tuningBetween: string | null;
  /**
   * The flaky tests and jobs of the repository recorded since the newest merged tuning task started, whatever runs the
   * report covers. Absent in a report stored before the list existed.
   */
  flaky?: FlakyLine[];
}

/** The figures of a report without its own history. */
export type ReportFigures = Omit<ChecksReport, 'previous' | 'tuningBetween' | 'flaky'>;

interface ReportInputs {
  repository: string;
  runs: FinishedReportRun[];
  rows: ChecksReportRows;
  /** The passes after a failure recorded since the newest merged tuning task started, oldest first. */
  recorded: FlakyRecorded[];
}

const HEALTHY_STEP_RESULTS = ['success', 'skipped', ''];

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

const medianOrZero = (values: number[]) => median(values) ?? 0;

function mean(values: number[]): number | null {
  return values.length === 0 ? null : sum(values) / values.length;
}

function present(values: Array<number | null>): number[] {
  return values.filter((value): value is number => value !== null);
}

export function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}

function msBetween(from: string | null, to: string | null): number | null {
  return from === null || to === null ? null : Date.parse(to) - Date.parse(from);
}

export const checkName = (row: Pick<CheckRow, 'name' | 'command'>): string => row.name ?? row.command;
export const checkRanMs = (row: Pick<CheckRow, 'startedAt' | 'endedAt'>): number | null =>
  msBetween(row.startedAt, row.endedAt);
export const checkWaitMs = (row: Pick<CheckRow, 'queuedAt' | 'startedAt'>): number | null =>
  msBetween(row.queuedAt, row.startedAt);

function endedMs(row: { endedAt: string | null }): number {
  return row.endedAt === null ? -Infinity : Date.parse(row.endedAt);
}

function newest<T extends { endedAt: string | null }>(rows: T[]): T | undefined {
  return rows.reduce<T | undefined>(
    (held, row) => (held === undefined || endedMs(row) > endedMs(held) ? row : held),
    undefined,
  );
}

function byCost(a: { costMs: number; name: string }, b: { costMs: number; name: string }): number {
  return b.costMs - a.costMs || a.name.localeCompare(b.name);
}

/** What a return costs: the median visit of the implement step plus the median visit of the step that returned. */
function returnCost(visits: VisitRow[], step: 'checks' | 'pipeline'): number {
  const medianOf = (name: string) =>
    medianOrZero(visits.filter((visit) => visit.step === name).map((visit) => visit.durationMs));
  return medianOf('implement') + medianOf(step);
}

/** The mean cores the samples of these rows' attempts show, for the source each row names; null with no sample. */
function coresUsed(rows: CheckRow[], inputs: ReportInputs, sourceOf: (row: CheckRow) => string): number | null {
  const wanted = new Set(rows.map((row) => `${row.attemptId}|${sourceOf(row)}`));
  const samples = inputs.rows.samples.filter((sample) => wanted.has(`${sample.attemptId}|${sample.source}`));
  return mean(samples.map((sample) => sample.cpuPercent / 100));
}

function checkLine(name: string, group: CheckRow[], inputs: ReportInputs, returnMs: number): CheckLine {
  const times = present(group.map(checkRanMs));
  const waitMs = sum(present(group.map(checkWaitMs)).map((wait) => Math.max(0, wait)));
  const held = present(group.map((row) => row.cores));
  const browser = group.filter((row) => (row.browserCores ?? 0) > 0);
  const returns = inputs.rows.loops.filter(
    (loop) =>
      loop.counter === 'checks' && group.some((row) => row.runId === loop.runId && loop.commands.includes(row.command)),
  ).length;
  return {
    name,
    runs: group.length,
    medianMs: medianOrZero(times),
    longestMs: Math.max(0, ...times),
    waitMs,
    coresHeld: median(held),
    coresUsed: coresUsed(group, inputs, (row) => String(row.commandIndex)),
    browserCoresHeld: median(present(browser.map((row) => row.browserCores))),
    browserCoresUsed:
      browser.length === 0 ? null : coresUsed(browser, inputs, (row) => rendererSampleSource(row.commandIndex)),
    returns,
    flakyPasses: inputs.rows.flaky.filter((flaky) => flaky.project === inputs.repository && flaky.test === name).length,
    costMs: sum(times) + waitMs + returns * returnMs,
  };
}

function checkLines(inputs: ReportInputs): CheckLine[] {
  const returnMs = returnCost(inputs.rows.visits, 'checks');
  return [...groupBy(inputs.rows.checks, checkName)]
    .map(([name, group]) => checkLine(name, group, inputs, returnMs))
    .sort(byCost);
}

/** The median time of the steps of the rows that list steps, by whether they are set-up steps; null when no row lists any. */
function stepMedian(group: CiJobRow[], setUp: boolean): number | null {
  const listed = group.flatMap((row) => (row.steps === null ? [] : [row.steps]));
  return median(listed.map((steps) => sum(steps.filter((step) => step.setUp === setUp).map((step) => step.ms))));
}

/** The first step that did not succeed in each failed row, by name. */
function failedStepsOf(group: CiJobRow[]): string[] {
  const names = group
    .filter((row) => row.result === 'failed')
    .flatMap((row) => row.steps?.find((step) => !HEALTHY_STEP_RESULTS.includes(step.result))?.name ?? []);
  return [...new Set(names)];
}

/** Whether the job ends after the other; at the same end the first name ends last. */
function endsAfter(job: CiJobRow, other: CiJobRow): boolean {
  return endedMs(job) > endedMs(other) || (endedMs(job) === endedMs(other) && job.name < other.name);
}

/** How many runs each job name ended last in: its row has the latest end of the run's jobs. A run with no end is skipped. */
function endsLastCounts(jobs: CiJobRow[]): Map<string, number> {
  const latest = new Map<number, CiJobRow>();
  for (const job of jobs) {
    const held = latest.get(job.runId);
    if (job.endedAt !== null && (!held || endsAfter(job, held))) latest.set(job.runId, job);
  }
  const counts = new Map<string, number>();
  for (const { name } of latest.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

function jobLine(name: string, group: CiJobRow[], inputs: ReportInputs, endsLast: number, returnMs: number): JobLine {
  const times = group.map((row) => row.durationMs);
  const waitMs = sum(group.map((row) => row.queuedMs ?? 0));
  const runIds = new Set(group.map((row) => row.runId));
  const projects = new Set(group.map((row) => row.project));
  const returns = inputs.rows.loops.filter(
    (loop) => loop.counter === 'pipeline' && runIds.has(loop.runId) && loop.jobs.includes(name),
  ).length;
  return {
    name,
    medianMs: medianOrZero(times),
    longestMs: Math.max(0, ...times),
    setUpMs: stepMedian(group, true),
    ownMs: stepMedian(group, false),
    waitMs,
    returns,
    failedSteps: failedStepsOf(group),
    rerunPasses: inputs.rows.flaky.filter((flaky) => projects.has(flaky.project) && flaky.test === name).length,
    costMs: sum(times) + waitMs + returns * returnMs,
    endsLastRuns: endsLast,
  };
}

function jobLines(inputs: ReportInputs): JobLine[] {
  const returnMs = returnCost(inputs.rows.visits, 'pipeline');
  const endsLast = endsLastCounts(inputs.rows.jobs);
  return [...groupBy(inputs.rows.jobs, (row) => row.name)]
    .map(([name, group]) => jobLine(name, group, inputs, endsLast.get(name) ?? 0, returnMs))
    .sort(byCost);
}

/** The job that ended last in most runs; a tie goes to the one that ended latest, then to the first name. */
function lastJobOf(lines: JobLine[], inputs: ReportInputs): ChecksReport['lastJob'] {
  const keys = new Map(inputs.runs.map((run) => [run.id, run.key]));
  const ranked = lines
    .filter((line) => line.endsLastRuns > 0)
    .flatMap((line) => {
      const row = newest(inputs.rows.jobs.filter((job) => job.name === line.name));
      return row ? [{ line, row }] : [];
    })
    .sort(
      (a, b) =>
        b.line.endsLastRuns - a.line.endsLastRuns ||
        endedMs(b.row) - endedMs(a.row) ||
        a.line.name.localeCompare(b.line.name),
    );
  const [first] = ranked;
  return first
    ? {
        name: first.line.name,
        runKey: keys.get(first.row.runId) ?? '',
        project: first.row.project,
        jobId: first.row.jobId,
      }
    : null;
}

/** The check with the highest cost, with its newest row. */
function costliestCheckOf(lines: CheckLine[], inputs: ReportInputs): ChecksReport['costliestCheck'] {
  const [first] = lines;
  const row = first ? newest(inputs.rows.checks.filter((check) => checkName(check) === first.name)) : undefined;
  if (!first || !row) return null;
  const runKey = inputs.runs.find((run) => run.id === row.runId)?.key ?? '';
  return { name: first.name, runKey, attemptId: row.attemptId, commandIndex: row.commandIndex };
}

/**
 * The figures of a repository's checks and CI over finished runs, from the rows stored with them. Lines are ordered by
 * their cost. `previous` and `tuningBetween` are carried as given.
 */
export function checksReport(
  inputs: ReportInputs,
  previous: ReportFigures | null,
  tuningBetween: string | null,
): ChecksReport {
  const checks = checkLines(inputs);
  const jobs = jobLines(inputs);
  return {
    repository: inputs.repository,
    runs: inputs.runs.length,
    checksMedianMs: medianOrZero(inputs.runs.map((run) => run.checksMs)),
    ciMedianMs: medianOrZero(inputs.runs.map((run) => run.ciMs)),
    checks,
    jobs,
    lastJob: lastJobOf(jobs, inputs),
    costliestCheck: costliestCheckOf(checks, inputs),
    previous,
    tuningBetween,
    flaky: flakyLines(inputs.recorded),
  };
}
