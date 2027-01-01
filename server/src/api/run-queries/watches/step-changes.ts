import { isReviewStep } from '../../../contract/steps/steps';
import type { ExchangeLog } from '../../../history/agent-calls/agent-call';
import type { LiveChange, StepEventChange, WatchChange } from '../../../live/change';
import { NO_SOURCES } from '../flow-parts';
import {
  isOfStep,
  reportOf,
  stepKinds,
  visitSourcesOf,
  withVisits,
  type StepDetailSources,
  type StepSources,
} from '../step-detail';
import { withSlowestPrepared } from '../../run-view/visits/prepared-wait';
import { oneStoredVisit, runningStepVisit } from '../step-visits';
import { requireRun } from '../run';
import { layDocuments, namedDocuments } from './part-watch';

/** What the changes of one batch move of the page of a step. */
interface Moved {
  /** The visit rows whose visit is built again. */
  visits: Set<number>;
  /** Every visit is built again. */
  all: boolean;
  /** The visit running now is built again. */
  running: boolean;
  /** The report of the code review is read again. */
  report: boolean;
}

type VisitChange = Extract<LiveChange, { kind: 'visit' }>;
type CheckChange = Extract<LiveChange, { kind: 'check' }>;

const byId = <T extends { id: number }>(left: T, right: T): number => left.id - right.id;

/** The visit rows with these ids (every row of the step when `ids` is null) and their exchanges and samples, laid over the kept ones. */
async function layStats(
  sources: StepDetailSources,
  kept: StepSources,
  ids: number[] | null,
  moved: Moved,
): Promise<StepSources> {
  const { run, name } = kept;
  const found = ids === null ? await sources.visits.listStats(run.id) : await sources.visits.statsByIds(run.id, ids);
  const rows = found.filter((stat) => isOfStep(name, stat));
  if (rows.length === 0) {
    return kept;
  }
  const read = new Set(rows.map((stat) => stat.id));
  for (const id of read) {
    moved.visits.add(id);
  }
  const held = ids === null ? [] : kept.stats.filter((stat) => !read.has(stat.id));
  const stats = [...held, ...rows].sort(byId);
  if (isReviewStep(name)) {
    return { ...kept, stats };
  }
  const log: ExchangeLog = await sources.visits.exchangeLog([...read]);
  const samples = await sources.visits.listSamples([...read]);
  const heldLog = ids === null ? [] : kept.exchanges.rows.filter((row) => !read.has(row.stepStatId));
  const heldSamples = ids === null ? [] : kept.samples.filter((sample) => !read.has(sample.stepStatId));
  return {
    ...kept,
    stats,
    exchanges: {
      rows: [...heldLog, ...log.rows].sort(byId),
      withText: new Set([...kept.exchanges.withText, ...log.withText]),
    },
    samples: [...heldSamples, ...samples].sort(byId),
  };
}

/** The visits of the step a change names: the row by its id, or every row of the step when the change has no id. */
async function layVisitChanges(
  sources: StepDetailSources,
  kept: StepSources,
  changes: readonly LiveChange[],
  moved: Moved,
): Promise<StepSources> {
  const own = changes.filter((change): change is VisitChange => change.kind === 'visit' && change.step === kept.name);
  if (own.length === 0) {
    return kept;
  }
  moved.running = true;
  moved.report = true;
  moved.all = own.some((change) => change.id === undefined);
  return layStats(sources, kept, moved.all ? null : own.flatMap((change) => change.id ?? []), moved);
}

/** The documents the changes name, and the visit rows they name that the page does not hold yet. */
async function layDocumentChanges(
  sources: StepDetailSources,
  kept: StepSources,
  changes: readonly LiveChange[],
  moved: Moved,
): Promise<StepSources> {
  const reading = { ...NO_SOURCES, every: stepKinds(kept.name) };
  const named = await namedDocuments(sources.documents, kept.run.id, reading, changes);
  if (named.length === 0) {
    return kept;
  }
  moved.report = true;
  moved.all ||= isReviewStep(kept.name);
  let next = { ...kept, documents: layDocuments(kept.documents, named, reading) };
  const unheld = new Set(
    named.map((document) => document.stepStatId).filter((id) => id !== 0 && !next.stats.some((stat) => stat.id === id)),
  );
  if (unheld.size > 0) {
    next = await layStats(sources, next, [...unheld], moved);
  }
  for (const { stepStatId } of named) {
    // A document of no visit is shown with the last one.
    const id = stepStatId === 0 ? next.stats.at(-1)?.id : stepStatId;
    if (id !== undefined) {
      moved.visits.add(id);
    }
  }
  return next;
}

/** The commands of the checks rounds the changes name, laid over the kept ones; every command of the run when a change names no round. */
async function layCommandChanges(
  sources: StepDetailSources,
  kept: StepSources,
  changes: readonly LiveChange[],
): Promise<StepSources> {
  const own = changes.filter((change): change is CheckChange => change.kind === 'check' && change.step === kept.name);
  if (kept.name !== 'checks' || own.length === 0) {
    return kept;
  }
  const { checkCommands } = sources;
  if (own.some((change) => change.round === undefined)) {
    return { ...kept, commands: await checkCommands.list(kept.run.id) };
  }
  const rounds = [...new Set(own.flatMap((change) => change.round ?? []))];
  const read = (await Promise.all(rounds.map((round) => checkCommands.listOfAttempt(kept.run.id, round)))).flat();
  const ids = new Set(read.map((command) => command.id));
  return { ...kept, commands: [...kept.commands.filter((command) => !ids.has(command.id)), ...read].sort(byId) };
}

/** The run row and what the step says of itself after a write of the run or a review round, and the events cursor after a step event. */
async function layRunChanges(
  sources: StepDetailSources,
  kept: StepSources,
  changes: readonly LiveChange[],
  events: readonly StepEventChange[],
  moved: Moved,
): Promise<StepSources> {
  let next = kept;
  if (changes.some((change) => ['run', 'status', 'removed'].includes(change.kind))) {
    const run = await requireRun(sources.runs, kept.run.key);
    const row = (await sources.statuses.latest(run.id)).get(kept.name);
    next = { ...kept, run, row, meta: await sources.meta(run, kept.name) };
    moved.running = true;
    moved.all ||= isReviewStep(kept.name);
    moved.report = true;
  }
  if (events.length > 0) {
    const eventsCursor = Math.max(next.meta.eventsCursor, ...events.map((event) => event.seq));
    next = { ...next, meta: { ...next.meta, eventsCursor } };
    moved.running = true;
  }
  return next;
}

/** The visits built again: those a change names, the one that was last and the one that is last now, and the running one. */
async function rebuild(
  sources: StepDetailSources,
  before: StepSources,
  next: StepSources,
  moved: Moved,
): Promise<StepSources> {
  if (isReviewStep(next.name)) {
    return moved.all || moved.running || moved.visits.size > 0 ? withVisits(sources, next) : next;
  }
  const wasLast = before.stats.at(-1)?.id;
  if (wasLast !== undefined && wasLast !== next.stats.at(-1)?.id) {
    moved.visits.add(wasLast);
  }
  const held = new Map(before.visits.map((visit) => [visit.id, visit]));
  const visitSources = visitSourcesOf(sources, next);
  const built = await Promise.all(
    next.stats.map(async (stat, index) => {
      const kept = held.get(stat.id);
      return kept && !moved.all && !moved.visits.has(stat.id)
        ? { visit: kept, fresh: false }
        : { visit: await oneStoredVisit(visitSources, stat, index === next.stats.length - 1), fresh: true };
    }),
  );
  // The visits built again read what their long waits waited for together; the kept ones have it.
  const fresh = built.filter((one) => one.fresh).map((one) => one.visit);
  const waited = new Map(
    (await withSlowestPrepared(sources.visitDeps.events, next.run.id, fresh)).map((visit, index) => [
      fresh[index],
      visit,
    ]),
  );
  const visits = built.map((one) => waited.get(one.visit) ?? one.visit);
  const running = moved.running
    ? await runningStepVisit(sources.visitDeps, next.run, next.name, next.row, next.stats)
    : next.running;
  return { ...next, visits, running };
}

/** The page of a step after a batch of changes: what each change names is read and laid over what the page keeps. */
export async function applyStepChanges(
  sources: StepDetailSources,
  kept: StepSources,
  changes: readonly WatchChange[],
): Promise<StepSources> {
  const live = changes.filter((change): change is LiveChange => change.kind !== 'event');
  const events = changes.filter((change): change is StepEventChange => change.kind === 'event');
  const moved: Moved = { visits: new Set(), all: false, running: false, report: false };
  let next = await layVisitChanges(sources, kept, live, moved);
  next = await layDocumentChanges(sources, next, live, moved);
  next = await layCommandChanges(sources, next, live);
  next = await layRunChanges(sources, next, live, events, moved);
  const report = moved.report ? await reportOf(sources, next.run, next.name) : next.report;
  return rebuild(sources, kept, { ...next, report }, moved);
}
