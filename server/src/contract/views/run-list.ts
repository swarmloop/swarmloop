import type { RunSummary } from '../api';
import type { RunState, StateReason } from '../states/run-state';
import { isPlanned } from '../states/planned';
import { waitsOnMerge } from '../states/waits';
import { stateWord } from '../states/state-words';

export type Part = 'active' | 'needs-you' | 'done' | 'planned' | 'all';

/** The part a run list group belongs to; a planned group is in no other part and in no count but its own. */
type GroupPart = 'active' | 'done' | 'planned';

/** One count per part, and `working`: the active groups that do not need you. */
export interface PartCounts {
  active: number;
  'needs-you': number;
  working: number;
  done: number;
  planned: number;
  all: number;
}

const RUN_OUTCOME_FILTERS = ['merged', 'closed', 'skipped', 'failed'] as const;

/** An outcome a list can be filtered by; `failed` is a run in the failed state. */
export type RunOutcomeFilter = (typeof RUN_OUTCOME_FILTERS)[number];

export function isRunOutcomeFilter(value: string): value is RunOutcomeFilter {
  return (RUN_OUTCOME_FILTERS as readonly string[]).includes(value);
}

/** A range of ISO instants, inclusive; a null side is open. */
export interface EndedRange {
  from: string | null;
  to: string | null;
}

/** What `GET /runs` asks: the part, the text, a cursor and the filters on a group's top run. */
export interface RunsQuery {
  part: Part;
  q: string;
  cursor?: string;
  backlog?: string;
  outcome?: RunOutcomeFilter;
  ended?: EndedRange;
  /** The key of an epic: the answer is that epic's subtask rows, with no filter and no cursor. */
  parent?: string;
}

/** Reads `<iso>..<iso>` with either side empty; null for anything else. */
export function parseEnded(value: string): EndedRange | null {
  const sides = value.split('..');
  if (sides.length !== 2) return null;
  if (sides.some((side) => side !== '' && Number.isNaN(Date.parse(side)))) return null;
  return { from: sides[0] || null, to: sides[1] || null };
}

type RunFilters = Pick<RunsQuery, 'backlog' | 'outcome' | 'ended'>;

function inRange(endedAt: string | undefined, range: EndedRange): boolean {
  if (endedAt === undefined) return false;
  const at = Date.parse(endedAt);
  return (range.from === null || at >= Date.parse(range.from)) && (range.to === null || at <= Date.parse(range.to));
}

/** Whether a group's top run passes the backlog, outcome and ended filters. */
function passes(top: RunSummary, filters: RunFilters): boolean {
  const { backlog, outcome, ended } = filters;
  if (backlog !== undefined && top.backlog?.name !== backlog) return false;
  if (outcome !== undefined && (outcome === 'failed' ? top.state !== 'failed' : top.outcome !== outcome)) return false;
  return ended === undefined || inRange(top.endedAt, ended);
}

const PARTS: readonly string[] = ['active', 'needs-you', 'done', 'planned', 'all'];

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

/** Whether a top-level active run waits for a person or has failed. */
export function needsYou(run: RunSummary): boolean {
  if (groupPart(run) !== 'active') return false;
  const { tone } = stateWord(run.state, run.stateReason ?? null, {}, (iso) => iso);
  return tone === 'person' || tone === 'error';
}

/** Whether a listed task needs a person or has failed: the group of its epic then opens by itself. */
export function needsLook(
  run: Pick<RunSummary, 'state' | 'stateReason' | 'parentKey' | 'merge' | 'mergeWait'>,
): boolean {
  const facts = { subtask: Boolean(run.parentKey), merge: run.merge, mergeWait: run.mergeWait };
  const { tone } = stateWord(run.state, run.stateReason, facts, (iso) => iso);
  return tone === 'person' || tone === 'error';
}

function groupPart(top: RunSummary): GroupPart {
  if (isPlanned(top.state, top.stateReason)) return 'planned';
  return isListedDone(top.state, top.stateReason) ? 'done' : 'active';
}

/** Whether a group is in the part the list offers when `part` has no match; `all` offers none. */
function offeredBy(part: Part, group: { part: GroupPart; needsYou: boolean }): boolean {
  if (part === 'all') return false;
  if (part === 'needs-you') return group.part === 'active' && !group.needsYou;
  return group.part === OFFERED[part];
}

/** The runs to show for a part and a query, the group counts of each part, and the query's matches in the other part. */
export function filterRuns(
  runs: RunSummary[],
  query: string,
  part: Part,
  filters: RunFilters = {},
): { visible: RunSummary[]; counts: PartCounts; otherMatches: number } {
  const { tops, children } = nested(runs);
  const needle = query.trim().toLowerCase();
  const matches = (run: RunSummary): boolean =>
    [run.title, run.name, run.key, run.backlog?.task ?? ''].some((text) => text.toLowerCase().includes(needle));
  const groups = tops
    .filter((top) => passes(top, filters))
    .map((top) => {
      const tasks = children.get(top.key) ?? [];
      return {
        part: groupPart(top),
        needsYou: needsYou(top),
        matched: [top, ...tasks].some(matches),
        runs: [top, ...tasks],
      };
    });
  const countOf = (of: GroupPart): number => groups.filter((group) => group.part === of).length;
  const needing = groups.filter((group) => group.needsYou).length;
  const counts = {
    active: countOf('active'),
    'needs-you': needing,
    working: countOf('active') - needing,
    done: countOf('done'),
    planned: countOf('planned'),
    all: groups.filter((group) => group.part !== 'planned').length,
  };
  const inPart = (group: { part: GroupPart; needsYou: boolean }): boolean => {
    if (part === 'all') return group.part !== 'planned';
    return part === 'needs-you' ? group.needsYou : group.part === part;
  };
  const visible = groups.filter((group) => group.matched && inPart(group)).flatMap((group) => group.runs);
  const otherMatches = groups.filter((group) => group.matched && offeredBy(part, group)).length;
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
  /** The cursor of the newer page, or null on the first page. */
  previous: string | null;
}

/** The rows a live change touched, the keys that left the list, and the counts after it. */
export interface RunChange {
  rows: RunSummary[];
  removed: string[];
  counts: PartCounts;
}
