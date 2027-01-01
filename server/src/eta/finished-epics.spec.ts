import { readFileSync } from 'fs';
import { join } from 'path';
import type { FinishedRunInput, TaskInput } from './eta.types';
import { epicEta } from './epic-eta';
import { median } from './median';
import { stepNumbers } from './step-numbers';

/** One finished epic of the fixture: its split, its end in minutes from the split, and its parts. */
interface FixtureEpic {
  split: string;
  done: number;
  /** [id, the ids it depends on, minutes from the split to its creation, to its first agent start, to its merge] */
  parts: [string, string, number, number, number][];
}

type FixturePart = FixtureEpic['parts'][number];

const MIN = 60_000;
const PLACES = 4;
/** A part is a task of the epic when it was created within this many minutes of the split. */
const AT_SPLIT_MIN = 5;

const { epics } = JSON.parse(readFileSync(join(__dirname, 'finished-epics.json'), 'utf8')) as { epics: FixtureEpic[] };

const startOf = (epic: FixtureEpic): number => Date.parse(epic.split);
const endOf = (epic: FixtureEpic): number => startOf(epic) + epic.done * MIN;
const at = (start: number, minutes: number): string => new Date(start + minutes * MIN).toISOString();

/** A finished part as the estimate reads it: its first entry is its first agent start and it ends at its merge. */
function partRun(start: number, parent: string, [, , created, started, merged]: FixturePart): FinishedRunInput {
  // The part's creation time is kept on it, so that a whole run measured from its creation would change the numbers.
  const run = {
    createdAt: at(start, created),
    lastFinishedAt: at(start, merged),
    mergedAt: at(start, merged),
    parentRunId: parent,
    epicAt: null,
    entries: [{ step: 'implement', startedAt: at(start, started), finishedAt: at(start, merged) }],
    waits: [],
  };
  return run;
}

/** A finished epic as the estimate reads it: its last step runs from its latest part's merge to its end. */
function epicRun(start: number, done: number, latestMerge: number): FinishedRunInput {
  return {
    lastFinishedAt: at(start, done),
    mergedAt: at(start, done),
    parentRunId: null,
    epicAt: at(start, 0),
    entries: [{ step: 'implement-improve', startedAt: at(start, latestMerge), finishedAt: at(start, done) }],
    waits: [],
  };
}

/** The finished runs the estimate reads from the epics given: each epic and each of its parts. */
function historyOf(earlier: readonly FixtureEpic[]): FinishedRunInput[] {
  return earlier.flatMap((epic) => {
    const start = startOf(epic);
    const latestMerge = Math.max(...epic.parts.map(([, , , , merged]) => merged));
    return [epicRun(start, epic.done, latestMerge), ...epic.parts.map((part) => partRun(start, epic.split, part))];
  });
}

/** The estimate of each epic at its split, from the epics that ended before it, with the parts it had at the split. */
function estimates(): { done: number; estimate: number }[] {
  return epics.flatMap((target) => {
    const split = startOf(target);
    const earlier = epics.filter((epic) => endOf(epic) <= split);
    const merged = earlier.reduce((count, epic) => count + epic.parts.length, 0);
    if (merged < 10) return [];
    const tasks = target.parts
      .filter(([, , created]) => created <= AT_SPLIT_MIN)
      .map(([id, deps]): TaskInput => ({ id, status: 'pending', depends: deps.split(' ').filter(Boolean) }));
    const table = stepNumbers(historyOf(earlier));
    const left = epicEta('implement', undefined, tasks, table, PLACES, new Date(split).toISOString(), 'part');
    return [{ done: target.done, estimate: left?.leftMs ?? NaN }];
  });
}

describe('the estimate of an epic at its split, on the finished epics', () => {
  it('has 18 epics with at least 10 merged parts ended before their split', () => {
    expect(estimates()).toHaveLength(18);
  });

  it('is between 0.7 and 1.4 of the real time at the median, and within a factor of two for at least 10 epics', () => {
    const ratios = estimates().map(({ done, estimate }) => estimate / (done * MIN));

    expect(median(ratios)).toBeGreaterThanOrEqual(0.7);
    expect(median(ratios)).toBeLessThanOrEqual(1.4);
    expect(ratios.filter((ratio) => ratio >= 0.5 && ratio <= 2).length).toBeGreaterThanOrEqual(10);
  });
});
