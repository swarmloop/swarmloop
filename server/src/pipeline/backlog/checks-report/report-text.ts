import type { FlakyLine } from './flaky-list';
import type { CheckLine, ChecksReport, JobLine, ReportFigures } from './report-figures';

const NOT_MEASURED = 'not measured';
const MINUTE_MS = 60_000;

/** A figure in the words of its line, given the figure and the runs of the report that counted it. */
type Words = (value: number, runs: number) => string;

/** The runs the report counted and the runs of the report before it: each figure is worded with the runs it was counted in. */
interface RunCounts {
  now: number;
  before: number;
}

const minutes: Words = (ms) => `${(ms / MINUTE_MS).toFixed(1)} min`;
/** A summed time as minutes a run, over the runs of the report it was summed in. */
const minutesPerRun: Words = (ms, runs) => `${(ms / runs / MINUTE_MS).toFixed(1)} min a run`;
const cores: Words = (value) => `${value.toFixed(2)} cores`;
/** A count with the runs it was counted in, such as `5 returns in 20 runs`. */
const countIn =
  (noun: string): Words =>
  (value, runs) =>
    `${value} ${noun} in ${runs} runs`;
const endsLastIn: Words = (value, runs) => `${value} of ${runs} runs`;
const times = countIn('times');
const returns = countIn('returns');
const passesAfterFailure = countIn('passes after a failure');
const passesOnRerun = countIn('passes on a re-run of the same commit');

function wordsOf(words: Words, value: number | null, runs: number): string {
  return value === null ? NOT_MEASURED : words(value, runs);
}

/** A figure in its words, followed by the figure the report before held for the same line in the same words when there is one. */
function figure<T>(
  line: T,
  before: T | undefined,
  pick: (line: T) => number | null,
  words: Words,
  runs: RunCounts,
): string {
  const now = wordsOf(words, pick(line), runs.now);
  return before === undefined ? now : `${now} (before: ${wordsOf(words, pick(before), runs.before)})`;
}

function checkText(line: CheckLine, before: CheckLine | undefined, runs: RunCounts): string {
  const of = (pick: (line: CheckLine) => number | null, words: Words) => figure(line, before, pick, words, runs);
  const browser =
    line.browserCoresHeld === null
      ? ''
      : `; its browser held ${of((l) => l.browserCoresHeld, cores)} and used ${of((l) => l.browserCoresUsed, cores)}`;
  return [
    `${line.name}: ran ${of((l) => l.runs, times)}`,
    `median ${of((l) => l.medianMs, minutes)}`,
    `longest ${of((l) => l.longestMs, minutes)}`,
    `waited ${of((l) => l.waitMs, minutesPerRun)} for a place`,
    `held ${of((l) => l.coresHeld, cores)} and used ${of((l) => l.coresUsed, cores)}${browser}; ` +
      `${of((l) => l.returns, returns)}; ${of((l) => l.flakyPasses, passesAfterFailure)}; ` +
      `cost ${of((l) => l.costMs, minutesPerRun)}`,
  ].join(', ');
}

function jobText(line: JobLine, before: JobLine | undefined, runs: RunCounts): string {
  const of = (pick: (line: JobLine) => number | null, words: Words) => figure(line, before, pick, words, runs);
  const failed = line.failedSteps.length === 0 ? '' : ` (failed step: ${line.failedSteps.join(', ')})`;
  return [
    `${line.name}: median ${of((l) => l.medianMs, minutes)}`,
    `longest ${of((l) => l.longestMs, minutes)}`,
    `set-up ${of((l) => l.setUpMs, minutes)} and own commands ${of((l) => l.ownMs, minutes)}`,
    `waited ${of((l) => l.waitMs, minutesPerRun)} for a runner`,
    `${of((l) => l.returns, returns)}${failed}`,
    of((l) => l.rerunPasses, passesOnRerun),
    `ends last in ${of((l) => l.endsLastRuns, endsLastIn)}`,
    `cost ${of((l) => l.costMs, minutesPerRun)}`,
  ].join(', ');
}

function flakyText(line: FlakyLine): string {
  const recorded = line.count === 1 ? 'once' : `${line.count} times`;
  return `${line.test}: recorded ${recorded}, in the runs ${line.runs.join(', ')}`;
}

/** The heading and the lines of the flaky tests recorded since the last tuning task started; nothing when there are none. */
function flakySection(report: ChecksReport): string[] {
  const lines = report.flaky ?? [];
  return lines.length === 0
    ? []
    : ['Flaky tests and jobs recorded since the last tuning task started, each to be fixed:', ...lines.map(flakyText)];
}

function closingText(report: ChecksReport): string {
  if (report.previous === null) return 'No report before this one';
  return report.tuningBetween === null
    ? 'No tuning task merged since the report before'
    : `Tuning task merged between the two reports: ${report.tuningBetween}`;
}

/**
 * The report as plain lines for the planner: minutes, counts and cores as figures with words, each beside the figure
 * before it. A summed time is minutes a run and a count names the runs it was counted in, each for its own report.
 */
export function reportText(report: ChecksReport): string {
  const before = report.previous ?? undefined;
  const runs: RunCounts = { now: report.runs, before: before?.runs ?? 0 };
  const median = (pick: (figures: ReportFigures) => number) =>
    figure<ReportFigures>(report, before, pick, minutes, runs);
  const previousCheck = (name: string) => before?.checks.find((line) => line.name === name);
  const previousJob = (name: string) => before?.jobs.find((line) => line.name === name);
  const previousNote = before === undefined ? '' : ` (the report before: ${before.runs} runs)`;
  return [
    `Checks and CI of ${report.repository} over the last ${report.runs} finished runs${previousNote}: a run spends a median of ${median((r) => r.checksMedianMs)} in checks and ${median((r) => r.ciMedianMs)} in CI`,
    // Right after the head, so the first lines the planner is given always hold them.
    ...flakySection(report),
    ...report.checks.map((line) => checkText(line, previousCheck(line.name), runs)),
    ...report.jobs.map((line) => jobText(line, previousJob(line.name), runs)),
    report.lastJob === null
      ? 'No job ended last in any run'
      : `The job that ends last, and so sets how long CI takes: ${report.lastJob.name}`,
    report.costliestCheck === null ? 'No check ran' : `The check that costs most: ${report.costliestCheck.name}`,
    closingText(report),
  ].join('\n');
}
