import type { RunEta } from '../../../contract/views/eta';
import type { ReadinessItem } from '../../../contract/views/readiness';
import type { LiveChange, WatchChange, BacklogChange } from '../../../live/change';
import type { LastMerge, LatestMainEvent, MilestoneOfBacklog } from '../../../history/backlog/record-reads';
import type { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { activeTasksOf, type BacklogSummaryReads } from '../../../history/backlog/summary-reads';
import type { BacklogRecord, MilestoneRecord } from '../../../history/backlog/writers';
import type { FigureReads, RunFiguresRow } from '../../../history/kept-figures/figure-reads';
import { milestoneScope } from '../../../history/kept-figures/figure-writes';
import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';
import { costsOfTotals, type MilestoneCost, type MilestoneTotals } from '../../../pipeline/backlog/milestone-cost';
import type { TaskFigures } from '../../../pipeline/backlog/task-figures';
import type { ReadinessService } from '../../../readiness/readiness.service';
import { figureKeysOf, mergeChanged } from '../shown-changes';

/** What the Overview's scopes read of the backlogs, once per answer. */
export interface BacklogFactsRead {
  backlogs: BacklogRecord[];
  milestones: MilestoneOfBacklog[];
  mainEvents: LatestMainEvent[];
  /** When each backlog's latest task merged, whether or not it is in a milestone. */
  lastMerges: LastMerge[];
  readiness: ReadinessItem[];
  /** The one milestone estimate of each active milestone, by milestone id; null when no task is open. */
  etas: ReadonlyMap<number, RunEta | null>;
  /** The kept cost of every milestone, the proposed ones included, by milestone id. */
  costs: ReadonlyMap<number, MilestoneCost>;
  /** The runs that hold a task of a backlog, in a milestone or not: the task counts, times and Where we are read them. */
  tasks: StatsTaskRow[];
}

/** The facts of a whole read with the kept totals rows of every milestone's scope that `costs` are worked out from. */
export interface TotaledBacklogFacts extends BacklogFactsRead {
  totals: MilestoneTotals;
}

/** The held read: the facts with every run's own kept figures, as `FigureReads.runRows(null)` reads them. */
export interface HeldBacklogFacts extends TotaledBacklogFacts {
  runs: RunFiguresRow[];
}

/** What a read of the facts reads from. */
export interface FactSources {
  backlogs: BacklogRepository;
  reads: BacklogSummaryReads;
  figures: TaskFigures;
  readiness: ReadinessService;
  figureReads: FigureReads;
}

/** The estimate of each active milestone of `milestones`, by milestone id, worked out from the task rows `tasks`. */
export async function estimatesOf(
  sources: FactSources,
  milestones: readonly MilestoneOfBacklog[],
  tasks: readonly StatsTaskRow[],
): Promise<ReadonlyMap<number, RunEta | null>> {
  const active = milestones.filter(({ status }) => status === 'active');
  return sources.figures.timeLeftOf(active, activeTasksOf(tasks));
}

/** The kept totals rows of these milestones' scopes in one read; no read for none. */
export function milestoneTotalsOf(
  sources: FactSources,
  milestones: readonly MilestoneOfBacklog[],
): Promise<MilestoneTotals> {
  return milestones.length === 0
    ? Promise.resolve([])
    : sources.figureReads.totals(milestones.map(({ id }) => milestoneScope(id)));
}

/** The kept cost of each of these milestones, by milestone id, from their totals rows. */
export function milestoneCostsOf(
  totals: MilestoneTotals,
  milestones: readonly MilestoneOfBacklog[],
): Map<number, MilestoneCost> {
  return costsOfTotals(
    totals,
    milestones.map(({ id }) => id),
  );
}

/** What the backlog changes of a batch left of the held lists, and the task rows they named. */
interface Draft {
  backlogs: BacklogRecord[];
  milestones: MilestoneOfBacklog[];
  mainEvents: LatestMainEvent[];
  tasks: StatsTaskRow[];
  /** The task rows the backlog changes named, held or read: their figure rows are read again. */
  named: StatsTaskRow[];
  /** Whether a backlog's milestones were read again, so the costs of the new set are read. */
  milestonesRead: boolean;
}

const byId = (a: { id?: number }, b: { id?: number }): number => (a.id ?? 0) - (b.id ?? 0);
const byBacklog = (a: { backlogId: number }, b: { backlogId: number }): number => a.backlogId - b.backlogId;
const byMilestone = (a: MilestoneOfBacklog, b: MilestoneOfBacklog): number =>
  a.backlogId - b.backlogId || a.number - b.number || a.id - b.id;

/** The held rows that `isAsked` does not name, then the rows read for what it names, in the order of a full read. */
function layOver<T>(
  held: readonly T[],
  read: readonly T[],
  isAsked: (row: T) => boolean,
  order: (a: T, b: T) => number,
): T[] {
  return [...held.filter((row) => !isAsked(row)), ...read].sort(order);
}

const isLive = (change: WatchChange): change is LiveChange =>
  change.kind !== 'event' && change.kind !== 'items' && change.kind !== 'backlog';

const writes = (change: LiveChange, ...columns: string[]): boolean =>
  change.kind === 'run' && change.columns.some((column) => columns.includes(column));

const namesTasks = (change: BacklogChange): boolean =>
  change.tasks.length > 0 || change.removedTasks.length > 0 || change.milestones.length > 0;

/** Whether a backlog change names this task row: by its slug, or by its milestone. */
const namesRow = (change: BacklogChange, row: StatsTaskRow): boolean =>
  change.tasks.includes(row.taskId) ||
  change.removedTasks.includes(row.taskId) ||
  (row.milestoneNumber !== null && change.milestones.includes(row.milestoneNumber));

function milestoneOf(record: BacklogRecord, milestone: MilestoneRecord): MilestoneOfBacklog {
  return {
    backlogName: record.name,
    backlogId: milestone.backlogId,
    id: milestone.id as number,
    number: milestone.number,
    title: milestone.title,
    goal: milestone.goal,
    status: milestone.status,
  };
}

/** The draft without a backlog that is gone. */
function withoutBacklog(draft: Draft, gone: BacklogRecord | undefined): Draft {
  if (gone === undefined) return draft;
  const mine = ({ backlogId }: { backlogId: number }): boolean => backlogId === gone.id;
  return {
    ...draft,
    backlogs: draft.backlogs.filter(({ id }) => id !== gone.id),
    milestones: draft.milestones.filter((row) => !mine(row)),
    mainEvents: draft.mainEvents.filter((row) => !mine(row)),
    tasks: draft.tasks.filter((row) => !mine(row)),
    named: [...draft.named, ...draft.tasks.filter(mine)],
  };
}

/**
 * Lays one backlog change over the draft: the record and the milestones when it names its own or its milestones, the
 * main events when it added events, and the task rows it names. A backlog the draft does not hold is read whole.
 */
async function applyBacklogChange(
  draft: Draft,
  change: BacklogChange,
  sources: FactSources,
  mainEvents: () => Promise<LatestMainEvent[]>,
): Promise<Draft> {
  const held = draft.backlogs.find(({ name }) => name === change.backlog);
  const whole = held === undefined;
  const readsMilestones = whole || change.milestones.length > 0;
  const record = readsMilestones || change.own ? await sources.backlogs.findBacklog(change.backlog) : held;
  if (record === null) return withoutBacklog(draft, held);
  const id = record.id as number;
  const [milestones, events, taskRows] = await Promise.all([
    readsMilestones ? sources.backlogs.milestones(id) : undefined,
    whole || change.events > 0 ? mainEvents() : undefined,
    whole || namesTasks(change) ? sources.reads.taskRows([id]) : undefined,
  ]);
  const asked = (row: StatsTaskRow): boolean => row.backlogId === id && (whole || namesRow(change, row));
  const read = taskRows?.filter(asked);
  const ownEvents = events?.filter((row) => row.backlogId === id);
  return {
    backlogs: layOver(draft.backlogs, [record], (row) => row.id === id, byId),
    milestones: milestones
      ? layOver(
          draft.milestones,
          milestones.map((row) => milestoneOf(record, row)),
          (row) => row.backlogId === id,
          byMilestone,
        )
      : draft.milestones,
    mainEvents: ownEvents
      ? layOver(draft.mainEvents, ownEvents, (row) => row.backlogId === id, byBacklog)
      : draft.mainEvents,
    tasks: read ? layOver(draft.tasks, read, asked, byId) : draft.tasks,
    named: read ? [...draft.named, ...draft.tasks.filter(asked), ...read] : draft.named,
    milestonesRead: draft.milestonesRead || milestones !== undefined,
  };
}

/** The held lists with every backlog change of the batch laid over them, one after another. */
async function applyBacklogChanges(
  held: HeldBacklogFacts,
  backlogChanges: readonly BacklogChange[],
  sources: FactSources,
): Promise<Draft> {
  let events: Promise<LatestMainEvent[]> | undefined;
  const mainEvents = (): Promise<LatestMainEvent[]> => (events ??= sources.backlogs.latestMainEvents());
  let draft: Draft = { ...held, named: [], milestonesRead: false };
  for (const change of backlogChanges) {
    draft = await applyBacklogChange(draft, change, sources, mainEvents);
  }
  return draft;
}

/** The keys of the held runs that are parts (subtasks) of the runs with these ids. */
function partsOf(runs: readonly RunFiguresRow[], ids: ReadonlySet<number>): string[] {
  return runs.filter(({ parentRunId }) => parentRunId !== null && ids.has(parentRunId)).map(({ key }) => key);
}

/** The keys of the held parents of the held parts among these keys: a part's figures are summed into its parent's row. */
function parentsOf(runs: readonly RunFiguresRow[], keys: ReadonlySet<string>): string[] {
  const keyOfId = new Map(runs.map(({ id, key }) => [id, key]));
  return runs.flatMap(({ key, parentRunId }) => {
    const parent = parentRunId === null || !keys.has(key) ? undefined : keyOfId.get(parentRunId);
    return parent === undefined ? [] : [parent];
  });
}

/**
 * The figure rows and the task rows of the runs the batch names, laid over the held ones by key. A run that is gone,
 * and the parts of a run that is gone, a run moved to another milestone or backlog, or a task a backlog change named,
 * are read by key too, and so is the parent of each part, whose row sums its parts' figures: the keys that give no row leave the held rows.
 */
async function applyRuns(
  held: readonly RunFiguresRow[],
  draft: Draft,
  live: readonly LiveChange[],
  sources: FactSources,
): Promise<{ runs: RunFiguresRow[]; tasks: StatsTaskRow[] }> {
  const figureKeys = figureKeysOf([...live]);
  const withParts = new Set(
    live
      .filter((change) => change.kind === 'removed' || writes(change, 'backlogId', 'milestoneId'))
      .map(({ key }) => key),
  );
  const ids = new Set([
    ...held.filter(({ key }) => withParts.has(key)).map(({ id }) => id),
    ...draft.named.map(({ id }) => id),
  ]);
  const named = new Set([...figureKeys, ...draft.named.map(({ key }) => key), ...partsOf(held, ids)]);
  const asked = new Set([...named, ...parentsOf(held, named)]);
  // The estimate reads a task row's own estimate, which no figure shows: its row is read again too.
  const taskKeys = [
    ...new Set([...figureKeys, ...live.filter((change) => writes(change, 'eta')).map(({ key }) => key)]),
  ];
  const [runRows, taskRows] = await Promise.all([
    sources.figureReads.runRows(null, { keys: [...asked] }),
    sources.reads.taskRows(undefined, taskKeys),
  ]);
  return {
    runs: layOver(held, runRows, ({ key }) => asked.has(key), byId),
    tasks: layOver(draft.tasks, taskRows, ({ key }) => taskKeys.includes(key), byId),
  };
}

/**
 * The held facts with a batch of changes laid over them: only what the batch names is read again, and the result
 * equals a whole read. Held rows are never changed in place; a lay-over builds new lists.
 */
export async function applyChanges(
  held: HeldBacklogFacts,
  changes: readonly WatchChange[],
  backlogChanges: readonly BacklogChange[],
  sources: FactSources,
): Promise<HeldBacklogFacts> {
  const live = changes.filter(isLive);
  const draft = await applyBacklogChanges(held, backlogChanges, sources);
  const readsMerges =
    mergeChanged([...live]) ||
    live.some((change) => writes(change, 'backlogId')) ||
    backlogChanges.some((change) => change.tasks.length > 0 || change.removedTasks.length > 0);
  const readsEstimates =
    draft.milestonesRead ||
    mergeChanged([...live]) ||
    live.some((change) => writes(change, 'backlogId', 'milestoneId')) ||
    backlogChanges.some(namesTasks);
  const readsTotals = live.length > 0 || draft.milestonesRead;
  const [{ runs, tasks }, lastMerges, readiness, totals] = await Promise.all([
    applyRuns(held.runs, draft, live, sources),
    readsMerges ? sources.backlogs.lastMerges() : held.lastMerges,
    changes.some(({ kind }) => kind === 'items')
      ? sources.readiness.report().then(({ items }) => items)
      : held.readiness,
    readsTotals ? milestoneTotalsOf(sources, draft.milestones) : held.totals,
  ]);
  const etas = readsEstimates ? await estimatesOf(sources, draft.milestones, tasks) : held.etas;
  const costs = readsTotals ? milestoneCostsOf(totals, draft.milestones) : held.costs;
  return {
    backlogs: draft.backlogs,
    milestones: draft.milestones,
    mainEvents: draft.mainEvents,
    lastMerges,
    readiness,
    etas,
    costs,
    totals,
    tasks,
    runs,
  };
}
