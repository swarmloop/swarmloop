import type { FlakyLine } from './flaky-list';
import type { CheckLine, ChecksReport, JobLine, ReportFigures } from './report-figures';

const NOT_MEASURED = 'not measured';

type Format = (value: number | null) => string;

function measured(format: (value: number) => string): Format {
  return (value) => (value === null ? NOT_MEASURED : format(value));
}

const minutes = measured((ms) => `${(ms / 60_000).toFixed(1)} min`);
const hours = measured((ms) => `${(ms / 3_600_000).toFixed(1)} h`);
const cores = measured((value) => `${value.toFixed(2)} cores`);
const count = measured((value) => String(value));

/** A figure, followed by the figure the report before held for the same line when there is one. */
function figure<T>(line: T, before: T | undefined, pick: (line: T) => number | null, format: Format): string {
  const now = format(pick(line));
  return before === undefined ? now : `${now} (before: ${format(pick(before))})`;
}

function checkText(line: CheckLine, before: CheckLine | undefined): string {
  const of = (pick: (line: CheckLine) => number | null, format: Format) => figure(line, before, pick, format);
  const browser =
    line.browserCoresHeld === null
      ? ''
      : `; its browser held ${of((l) => l.browserCoresHeld, cores)} and used ${of((l) => l.browserCoresUsed, cores)}`;
  return [
    `${line.name}: ran ${of((l) => l.runs, count)} times`,
    `median ${of((l) => l.medianMs, minutes)}`,
    `longest ${of((l) => l.longestMs, minutes)}`,
    `waited ${of((l) => l.waitMs, minutes)} for a place`,
    `held ${of((l) => l.coresHeld, cores)} and used ${of((l) => l.coresUsed, cores)}${browser}; ` +
      `${of((l) => l.returns, count)} returns; ${of((l) => l.flakyPasses, count)} passes after a failure; ` +
      `cost ${of((l) => l.costMs, hours)}`,
  ].join(', ');
}

function jobText(line: JobLine, before: JobLine | undefined): string {
  const of = (pick: (line: JobLine) => number | null, format: Format) => figure(line, before, pick, format);
  const failed = line.failedSteps.length === 0 ? '' : ` (failed step: ${line.failedSteps.join(', ')})`;
  return [
    `${line.name}: median ${of((l) => l.medianMs, minutes)}`,
    `longest ${of((l) => l.longestMs, minutes)}`,
    `set-up ${of((l) => l.setUpMs, minutes)} and own commands ${of((l) => l.ownMs, minutes)}`,
    `waited ${of((l) => l.waitMs, minutes)} for a runner`,
    `${of((l) => l.returns, count)} returns${failed}`,
    `${of((l) => l.rerunPasses, count)} passes on a re-run of the same commit`,
    `ends last in ${of((l) => l.endsLastRuns, count)} runs`,
    `cost ${of((l) => l.costMs, hours)}`,
  ].join(', ');
}

function flakyText(line: FlakyLine): string {
  const times = line.count === 1 ? 'once' : `${line.count} times`;
  return `${line.test}: recorded ${times}, in the runs ${line.runs.join(', ')}`;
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

/** The report as plain lines for the planner: minutes, hours and cores as figures with words, each beside the figure before it. */
export function reportText(report: ChecksReport): string {
  const before = report.previous ?? undefined;
  const median = (pick: (figures: ReportFigures) => number) => figure<ReportFigures>(report, before, pick, minutes);
  const previousCheck = (name: string) => before?.checks.find((line) => line.name === name);
  const previousJob = (name: string) => before?.jobs.find((line) => line.name === name);
  return [
    `Checks and CI of ${report.repository} over the last ${report.runs} finished runs: a run spends a median of ${median((r) => r.checksMedianMs)} in checks and ${median((r) => r.ciMedianMs)} in CI`,
    // Right after the head, so the first lines the planner is given always hold them.
    ...flakySection(report),
    ...report.checks.map((line) => checkText(line, previousCheck(line.name))),
    ...report.jobs.map((line) => jobText(line, previousJob(line.name))),
    report.lastJob === null
      ? 'No job ended last in any run'
      : `The job that ends last, and so sets how long CI takes: ${report.lastJob.name}`,
    report.costliestCheck === null ? 'No check ran' : `The check that costs most: ${report.costliestCheck.name}`,
    closingText(report),
  ].join('\n');
}
