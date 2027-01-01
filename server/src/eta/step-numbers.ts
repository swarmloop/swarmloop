import type { RunKind } from '../contract/views/eta';
import type { EtaTable, FinishedRunInput, KindNumbers } from './eta.types';
import { median } from './median';
import { runKind, workingMs } from './working-time';

const SAMPLE_RUNS = 50;

const KINDS: readonly RunKind[] = ['plain', 'epic', 'subtask'];

interface Ended {
  run: FinishedRunInput;
  end: string;
}

/** When a run's samples end: at its merge when it has one, else at its last finished step; a subtask that never merged has no end. */
function endOf(run: FinishedRunInput, kind: RunKind): string | null {
  return run.mergedAt ?? (kind === 'subtask' ? null : run.lastFinishedAt);
}

/** The newest runs first, by their end. */
function newestFirst(runs: readonly Ended[]): Ended[] {
  return [...runs].sort((a, b) => Date.parse(b.end) - Date.parse(a.end));
}

function firstEntries(run: FinishedRunInput): Map<string, string> {
  const first = new Map<string, string>();
  for (const { step, startedAt } of run.entries) {
    const known = first.get(step);
    if (known === undefined || Date.parse(startedAt) < Date.parse(known)) {
      first.set(step, startedAt);
    }
  }
  return first;
}

/** The working time of a whole run: from its first entry into any step to its end; null for a run with no entry. */
function wholeMs({ run, end }: Ended): number | null {
  const starts = [...firstEntries(run).values()];
  if (starts.length === 0) return null;
  const start = starts.reduce((earliest, at) => (Date.parse(at) < Date.parse(earliest) ? at : earliest));
  return workingMs(start, end, run.waits);
}

/** The median working time of a whole run over the newest runs of the list that have an entry. */
function wholeMedian(runs: readonly Ended[]): number | null {
  const times = newestFirst(runs).flatMap((ended) => {
    const ms = wholeMs(ended);
    return ms === null ? [] : [ms];
  });
  return median(times.slice(0, SAMPLE_RUNS));
}

/** The median working time of one visit of each step, from the visits of the newest runs that entered it. */
function visitNumbers(runs: readonly Ended[]): Record<string, number> {
  const samples = new Map<string, number[]>();
  const taken = new Map<string, number>();
  for (const { run } of runs) {
    for (const step of new Set(run.entries.map((entry) => entry.step))) {
      const count = taken.get(step) ?? 0;
      if (count >= SAMPLE_RUNS) continue;
      taken.set(step, count + 1);
      const times = run.entries
        .filter((entry) => entry.step === step)
        .map((entry) => workingMs(entry.startedAt, entry.finishedAt, run.waits));
      samples.set(step, [...(samples.get(step) ?? []), ...times]);
    }
  }
  return Object.fromEntries([...samples].map(([step, times]) => [step, median(times) ?? 0]));
}

function numbersFor(runs: Ended[]): KindNumbers {
  const newest = newestFirst(runs);
  const samples = new Map<string, number[]>();
  const taken = new Map<string, number>();
  for (const { run, end } of newest) {
    for (const [step, startedAt] of firstEntries(run)) {
      const count = taken.get(step) ?? 0;
      if (count < SAMPLE_RUNS) {
        taken.set(step, count + 1);
        samples.set(step, [...(samples.get(step) ?? []), workingMs(startedAt, end, run.waits)]);
      }
    }
  }
  const steps: Record<string, number[]> = {};
  for (const [step, values] of samples) {
    steps[step] = [...values].sort((a, b) => a - b);
  }
  return { steps, visits: visitNumbers(newest) };
}

/** The sorted samples per step and kind of run, from the newest finished runs of that kind that entered the step. */
export function stepNumbers(runs: readonly FinishedRunInput[]): EtaTable {
  const grouped: Record<RunKind, Ended[]> = { plain: [], epic: [], subtask: [] };
  for (const run of runs) {
    const kind = runKind(run);
    const end = endOf(run, kind);
    if (end !== null) {
      grouped[kind].push({ run, end });
    }
  }
  const kinds = Object.fromEntries(KINDS.map((kind) => [kind, numbersFor(grouped[kind])])) as Record<
    RunKind,
    KindNumbers
  >;
  return {
    ...kinds,
    unstarted: {
      part: wholeMedian(grouped.subtask),
      task: wholeMedian([...grouped.plain, ...grouped.epic]),
    },
  };
}
