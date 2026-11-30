import type { RunSummary } from '../api';
import type { RunState, StateReason } from '../states/run-state';
import { isPlanned } from '../states/planned';
import { waitsOnMerge } from '../states/waits';

export type Part = 'active' | 'done' | 'planned' | 'all';

/** The part a run list group belongs to; a planned group is in no other part and in no count but its own. */
type GroupPart = Exclude<Part, 'all'>;

export interface PartCounts {
  active: number;
  done: number;
  planned: number;
  all: number;
}

const PARTS: readonly string[] = ['active', 'done', 'planned', 'all'];

/** The part whose matches the list offers when its own part has none: active and done offer each other, planned offers active. */
const OFFERED: Record<GroupPart, GroupPart> = { active: 'done', done: 'active', planned: 'active' };

/** Whether a run is shown among the done runs: it is done, or its work is done and it waits on its merge. */
export function isListedDone(state: RunState, reason: StateReason | null | undefined): boolean {
  return state === 'done' || waitsOnMerge(state, reason);
}

export function parsePart(value: string | null): Part {
  return PARTS.includes(value ?? '') ? (value as Part) : 'active';
}

/** The runs that are not shown under a parent, and each parent's subtasks in list order. */
export function nested(visible: RunSummary[]): { tops: RunSummary[]; children: Map<string, RunSummary[]> } {
  const keys = new Set(visible.map((run) => run.key));
  const children = new Map<string, RunSummary[]>();
  const tops: RunSummary[] = [];
  for (const run of visible) {
    if (run.parentKey && keys.has(run.parentKey)) {
      children.set(run.parentKey, [...(children.get(run.parentKey) ?? []), run]);
    } else {
      tops.push(run);
    }
  }
  return { tops, children };
}

function groupPart(top: RunSummary): GroupPart {
  if (isPlanned(top.state, top.stateReason)) return 'planned';
  return isListedDone(top.state, top.stateReason) ? 'done' : 'active';
}

/** The runs to show for a part and a query, the group counts of each part, and the query's matches in the other part. */
export function filterRuns(
  runs: RunSummary[],
  query: string,
  part: Part,
): { visible: RunSummary[]; counts: PartCounts; otherMatches: number } {
  const { tops, children } = nested(runs);
  const needle = query.trim().toLowerCase();
  const matches = (run: RunSummary): boolean =>
    [run.title, run.name, run.key].some((text) => text.toLowerCase().includes(needle));
  const groups = tops.map((top) => {
    const tasks = children.get(top.key) ?? [];
    return {
      part: groupPart(top),
      matched: [top, ...tasks].some(matches),
      runs: [top, ...tasks],
    };
  });
  const countOf = (of: GroupPart): number => groups.filter((group) => group.part === of).length;
  const counts = {
    active: countOf('active'),
    done: countOf('done'),
    planned: countOf('planned'),
    all: groups.filter((group) => group.part !== 'planned').length,
  };
  const inPart = (group: { part: GroupPart }): boolean =>
    part === 'all' ? group.part !== 'planned' : group.part === part;
  const visible = groups.filter((group) => group.matched && inPart(group)).flatMap((group) => group.runs);
  const otherMatches =
    part === 'all' ? 0 : groups.filter((group) => group.matched && group.part === OFFERED[part]).length;
  return { visible, counts, otherMatches };
}

/** One answer of `GET /runs` and the `runs` event: whole groups (a top-level run with its subtasks) in view order. */
export interface RunsPage {
  runs: RunSummary[];
  counts: PartCounts;
  /** The visible runs of the other part that match the text. */
  otherMatches: number;
  /** The cursor of the next page, or null on the last page. */
  next: string | null;
}

/** The rows a live change touched, the keys that left the list, and the counts after it. */
export interface RunChange {
  rows: RunSummary[];
  removed: string[];
  counts: PartCounts;
}
