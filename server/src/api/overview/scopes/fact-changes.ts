import type { RunEta } from '../../../contract/views/eta';
import type { ReadinessItem } from '../../../contract/views/readiness';
import type { LiveChange, WatchChange, BacklogChange } from '../../../live/change';
import type { LastMerge, LatestMainEvent, MilestoneOfBacklog } from '../../../history/backlog/record-reads';
import type { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { activeTasksOf, keepsRow, type BacklogSummaryReads } from '../../../history/backlog/summary-reads';
import type { BacklogRecord, MilestoneRecord } from '../../../history/backlog/writers';
import type { FigureReads } from '../../../history/kept-figures/figure-reads';
import {
  bySettled,
  type MilestoneRunFigures,
  type SettledTasks,
  type UnitReads,
  type UnitScope,
} from '../../../history/kept-figures/units/unit-reads';
import { milestoneScope } from '../../../history/kept-figures/figure-writes';
import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';
import { costsOfTotals, type MilestoneCost, type MilestoneTotals } from '../../../pipeline/backlog/milestone-cost';
import type { TaskFigures } from '../../../pipeline/backlog/task-figures';
import type { ReadinessService } from '../../../readiness/readiness.service';
import { figureKeysOf, mergeChanged } from '../shown-changes';
import { laidMilestoneFigures, shapesToRead } from './kept-milestone-figures';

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
  /** The runs that hold a task of a backlog that is open or in an active milestone: the task counts, times and Where we are read them. */
  tasks: StatsTaskRow[];
}

/** The facts of a whole read with the kept totals rows of every milestone's scope that `costs` are worked out from. */
export interface TotaledBacklogFacts extends BacklogFactsRead {
  totals: MilestoneTotals;
}

/** The held read: the facts with what the database counted over the runs, which the figures of every backlog are summed from. */
export interface HeldBacklogFacts extends TotaledBacklogFacts {
  /** What each milestone's runs come to, all time. */
  milestoneFigures: MilestoneRunFigures[];
  /** The tasks that are merged or skipped outside an active milestone, counted by backlog, milestone and status. */
  settled: SettledTasks[];
}

/** What a read of the facts reads from. */
export interface FactSources {
  backlogs: BacklogRepository;
  reads: BacklogSummaryReads;
  figures: TaskFigures;
  readiness: ReadinessService;
  figureReads: FigureReads;
  unitReads: UnitReads;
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

/** What the backlog changes of a batch left of the held lists. */
interface Draft {
  backlogs: BacklogRecord[];
  milestones: MilestoneOfBacklog[];
  mainEvents: LatestMainEvent[];
  tasks: StatsTaskRow[];
  /** Whether a backlog's milestones were read again, so the costs of the new set are read. */
  milestonesRead: boolean;
  /** The milestones and the backlogs the backlog changes moved the runs of: what the database counts is read again for them. */
  unitScope: UnitScopeSets;
}

/** The milestones and the backlogs, by id, whose runs a change moved: a backlog counts for the tasks that are in no milestone. */
interface UnitScopeSets {
  milestoneIds: Set<number>;
  backlogIds: Set<number>;
}

/** Adds where a run counts to the scope: its milestone, or its backlog when it has none. */
function scopeRun(
  scope: UnitScopeSets,
  { milestoneId, backlogId }: { milestoneId: number | null; backlogId: number | null },
): void {
  if (milestoneId !== null) scope.milestoneIds.add(milestoneId);
  else if (backlogId !== null) scope.backlogIds.add(backlogId);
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
    unitScope: draft.unitScope,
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
  const unitScope = scopeOfBacklogChange(draft, change, { id, whole, milestones, read });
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
    milestonesRead: draft.milestonesRead || milestones !== undefined,
    unitScope,
  };
}

/**
 * The scope a backlog change adds: a backlog read whole, all its milestones; a changed milestone, itself; a named task,
 * where it counted before (the held row) and where it counts now (the row read).
 */
function scopeOfBacklogChange(
  draft: Draft,
  change: BacklogChange,
  {
    id,
    whole,
    milestones,
    read,
  }: { id: number; whole: boolean; milestones: MilestoneRecord[] | undefined; read: StatsTaskRow[] | undefined },
): UnitScopeSets {
  const scope = {
    milestoneIds: new Set(draft.unitScope.milestoneIds),
    backlogIds: new Set(draft.unitScope.backlogIds),
  };
  if (whole) scope.backlogIds.add(id);
  for (const milestone of milestones ?? []) {
    if (whole || change.milestones.includes(milestone.number)) scope.milestoneIds.add(milestone.id as number);
  }
  for (const row of [
    ...(read ?? []),
    ...draft.tasks.filter((held) => held.backlogId === id && namesRow(change, held)),
  ]) {
    scopeRun(scope, row);
  }
  return scope;
}

/** The held lists with every backlog change of the batch laid over them, one after another. */
async function applyBacklogChanges(
  held: HeldBacklogFacts,
  backlogChanges: readonly BacklogChange[],
  sources: FactSources,
): Promise<Draft> {
  let events: Promise<LatestMainEvent[]> | undefined;
  const mainEvents = (): Promise<LatestMainEvent[]> => (events ??= sources.backlogs.latestMainEvents());
  let draft: Draft = { ...held, milestonesRead: false, unitScope: { milestoneIds: new Set(), backlogIds: new Set() } };
  for (const change of backlogChanges) {
    draft = await applyBacklogChange(draft, change, sources, mainEvents);
  }
  return draft;
}

/** The columns of a run row that move what the database counts over the runs: what ended, where it counts and what it belongs to. */
const UNIT_COLUMNS = ['mergeOutcome', 'doneAt', 'parentRunId', 'milestoneId', 'backlogId', 'taskStatus'];

/** Whether the batch moves the runs the database counts: a run that ended or is gone, a run that moved, a task or a milestone written. */
export function movesUnits(live: readonly LiveChange[], backlogChanges: readonly BacklogChange[]): boolean {
  return (
    live.some((change) => change.kind === 'removed' || writes(change, ...UNIT_COLUMNS)) ||
    backlogChanges.some(namesTasks)
  );
}

/**
 * The task rows of the runs the batch names, laid over the held ones by key. A task that is settled outside an active
 * milestone is no row, and the keys that give no row leave the held rows. The estimate reads a task row's own
 * estimate, which no figure shows: its row is read again too.
 */
async function applyTasks(draft: Draft, live: readonly LiveChange[], sources: FactSources): Promise<StatsTaskRow[]> {
  const taskKeys = [
    ...new Set([...figureKeysOf([...live]), ...live.filter((change) => writes(change, 'eta')).map(({ key }) => key)]),
  ];
  const taskRows = await sources.reads.taskRows(undefined, taskKeys);
  return layOver(draft.tasks, taskRows.filter(keepsRow), ({ key }) => taskKeys.includes(key), byId);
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
  const unitScope = await unitScopeOf(held, draft, live, sources);
  const shapeIds = shapesToRead(held, draft.milestones, [...(unitScope?.milestoneIds ?? [])]);
  const [tasks, figures, lastMerges, readiness, totals] = await Promise.all([
    applyTasks(draft, live, sources),
    readMoved(sources, unitScope, shapeIds),
    readsMerges ? sources.backlogs.lastMerges() : held.lastMerges,
    changes.some(({ kind }) => kind === 'items')
      ? sources.readiness.report().then(({ items }) => items)
      : held.readiness,
    readsTotals ? milestoneTotalsOf(sources, draft.milestones) : held.totals,
  ]);
  const etas = readsEstimates ? await estimatesOf(sources, draft.milestones, tasks) : held.etas;
  const costs = readsTotals ? milestoneCostsOf(totals, draft.milestones) : held.costs;
  const milestoneFigures = readsTotals
    ? laidMilestoneFigures(
        held,
        { milestones: draft.milestones, totals },
        { ids: shapeIds, read: figures?.shapes ?? new Map() },
      )
    : held.milestoneFigures;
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
    milestoneFigures,
    settled: figures && unitScope ? settledAfter(held.settled, figures.settled, unitScope) : held.settled,
  };
}

/** What the database counts again for the runs the batch moved: the settled tasks of their scope and the shape of the milestones asked. */
const readMoved = (sources: FactSources, scope: UnitScope | undefined, shapeIds: readonly number[]) =>
  scope || shapeIds.length > 0
    ? sources.unitReads.of(null, { settled: scope !== undefined, scope, shapeOf: shapeIds })
    : undefined;

/** The held settled groups with the groups of the scope read again laid over them. */
const settledAfter = (held: SettledTasks[], read: SettledTasks[], scope: UnitScope): SettledTasks[] =>
  layOver(held, read, (group) => inUnitScope(scope, group), bySettled);

const inUnitScope = (scope: UnitScope, { milestoneId, backlogId }: SettledTasks): boolean =>
  milestoneId === null ? scope.backlogIds.includes(backlogId) : scope.milestoneIds.includes(milestoneId);

/**
 * The milestones and the backlogs whose runs the batch moved, which the database counts again, or none when it moved no
 * run in or out of a count. A change names a run by key: where it counts now is read by key, and where it counted before
 * is in the held task rows.
 */
async function unitScopeOf(
  held: HeldBacklogFacts,
  draft: Draft,
  live: readonly LiveChange[],
  sources: FactSources,
): Promise<UnitScope | undefined> {
  const scope = {
    milestoneIds: new Set(draft.unitScope.milestoneIds),
    backlogIds: new Set(draft.unitScope.backlogIds),
  };
  const keys = [
    ...new Set(
      live.filter((change) => change.kind === 'removed' || writes(change, ...UNIT_COLUMNS)).map(({ key }) => key),
    ),
  ];
  for (const row of [...held.tasks, ...draft.tasks]) {
    if (keys.includes(row.key)) scopeRun(scope, row);
  }
  for (const found of keys.length > 0 ? await sources.unitReads.scopesOf(keys) : []) scopeRun(scope, found);
  for (const change of live) {
    if (change.kind === 'removed') change.scope?.forEach((found) => scopeRun(scope, found));
  }
  return scope.milestoneIds.size + scope.backlogIds.size === 0
    ? undefined
    : { milestoneIds: [...scope.milestoneIds], backlogIds: [...scope.backlogIds] };
}
