import type { RunState } from '../contract/states/run-state';
import type { PhaseTimes } from '../core/output/phase-times';
import type { LiveRunUsage } from './run-usage';
import type { BacklogChange, LiveChange, WatchChange } from '../live/change';
import { LiveWatches } from '../live/watch-registry';
import type { DoneLatelyItem } from '../contract/views/overview/done';
import type { BacklogLive } from './backlogs/backlog-live';
import type { DoneLatelyService } from './done-lately/done-lately.service';
import type { LiveGateway } from './live.gateway';
import type { LivePush, OverviewQuery } from './overview/live-push';
import type { BacklogFacts } from './overview/scopes/backlog-facts';
import type { StatsPush, StatsQuery } from './stats/push';
import type { RunQueriesService } from './run-queries/run-queries.service';
import type { RunUsageReader } from './run-usage';

/** The change of a run write, for specs that are about the run that changed and not about what it wrote. */
export function runChanged(key: string): LiveChange {
  return { kind: 'run', key, columns: ['state'] };
}

/** The change of a backlog write that saved one task, for specs that are about the write and not what it wrote. */
export function backlogWritten(backlog = 'main'): BacklogChange {
  return {
    backlog,
    own: false,
    mergeMode: false,
    tasks: ['task'],
    descriptions: [],
    removedTasks: [],
    milestones: [],
    firstDecisionId: null,
    requirements: false,
    events: 0,
  };
}

/** A reader that gives no usage entries, for specs that are not about usage. */
export function noUsage(): RunUsageReader {
  return { entries: jest.fn().mockResolvedValue([]) } as unknown as RunUsageReader;
}

/** A reader that gives the same entries for every key; an entry that leaves out its worked time has none. */
export function usageOf(entries: Array<Omit<LiveRunUsage, 'workedMs'> & { workedMs?: number }>): RunUsageReader {
  const full = entries.map((entry): LiveRunUsage => ({ workedMs: 0, ...entry }));
  return { entries: jest.fn().mockResolvedValue(full) } as unknown as RunUsageReader;
}

/** A Done lately service that gives no items, for specs that are not about Done lately. */
export function noDone(): DoneLatelyService {
  return doneOf([]).service;
}

/**
 * A Done lately service whose items and accepted milestones (by number, for every backlog) are set by the spec;
 * `fromView`, `baseline` and `latest` answer the current items, and `acceptedAmong` the accepted numbers asked for.
 */
export function doneOf(first: DoneLatelyItem[]) {
  const held = { items: first, accepted: new Set<number>() };
  const service = {
    fromView: jest.fn(async () => held.items),
    baseline: jest.fn(async () => ({
      items: held.items,
      accepted: [...held.accepted].map((number) => `main/${number}`),
    })),
    acceptedAmong: jest.fn(async (_backlog: string, numbers: number[]) => numbers.filter((n) => held.accepted.has(n))),
    latest: jest.fn(async () => held.items),
  } as unknown as DoneLatelyService;
  return { service, held };
}

/** A live push that records the queries watched, the views it was asked to answer again and the sockets forgotten. */
export function pushOf() {
  const watched: Array<{ socket: string; query: OverviewQuery }> = [];
  const refreshed: unknown[] = [];
  const refreshedChanges: LiveChange[][] = [];
  const refreshedBacklog: BacklogChange[][] = [];
  const forgotten: string[] = [];
  const push = {
    watch: async (socket: { id: string }, query: OverviewQuery) => void watched.push({ socket: socket.id, query }),
    refresh: async (view: unknown, changes: LiveChange[], backlogChanges: BacklogChange[]) => {
      refreshed.push(view);
      refreshedChanges.push(changes);
      refreshedBacklog.push(backlogChanges);
    },
    watched: () => watched.length > 0,
    forget: (id: string) => void forgotten.push(id),
  } as unknown as LivePush;
  return { push, watched, refreshed, refreshedChanges, refreshedBacklog, forgotten };
}

/** A live push for specs that are not about the Overview. */
export function noPush(): LivePush {
  return pushOf().push;
}

/**
 * Backlog facts that record the batches laid over them, and give the readiness changes the spec sets. `onApply` runs
 * as a batch is laid over them, and a throw of it fails that apply.
 */
export function factsOf(readiness: WatchChange[] = [], onApply: () => void = () => undefined) {
  const applied: Array<{ changes: readonly WatchChange[]; backlogChanges: readonly BacklogChange[] }> = [];
  const facts = {
    apply: async (changes: readonly WatchChange[], backlogChanges: readonly BacklogChange[]) => {
      onApply();
      applied.push({ changes, backlogChanges });
    },
    readinessChanges: async () => readiness,
  } as unknown as BacklogFacts;
  return { facts, applied };
}

/** Backlog facts for specs that are not about the held facts. */
export function noFacts(): BacklogFacts {
  return factsOf().facts;
}

/** A backlog live service for specs that are not about backlogs: it has no event for any batch. */
export function noBacklogLive(): BacklogLive {
  return { parts: async () => [] } as unknown as BacklogLive;
}

/** A registry of watched reads with no definitions: every watch is answered with nothing. */
export function noWatches(): LiveWatches {
  return new LiveWatches();
}

/** A Stats push that records the queries watched, the sockets forgotten and the changes it was asked to answer again. */
export function statsPushOf() {
  const watched: Array<{ socket: string; query: StatsQuery }> = [];
  const forgotten: string[] = [];
  const refreshed: Array<{ changes: LiveChange[]; backlogChanges: BacklogChange[] }> = [];
  const push = {
    watch: async (socket: { id: string }, query: StatsQuery) => void watched.push({ socket: socket.id, query }),
    forget: (id: string) => void forgotten.push(id),
    refresh: async (changes: LiveChange[], backlogChanges: BacklogChange[]) =>
      void refreshed.push({ changes, backlogChanges }),
  } as unknown as StatsPush;
  return { push, watched, forgotten, refreshed };
}

/** A Stats push for specs that are not about Stats. */
export function noStats(): StatsPush {
  return statsPushOf().push;
}

/**
 * A runs service whose `flowWithNotes` gives the page of the key, whose `flowParts` gives no part to lay over a page, and whose
 * `tasks` gives its task section, each recording the keys it was asked for.
 */
export function runsOf(pages: Record<string, object> = {}, sections: Record<string, object> = {}) {
  const built: string[] = [];
  const tasked: string[] = [];
  const service = {
    flowWithNotes: async (key: string) => {
      built.push(key);
      return { view: pages[key] ?? { key }, notes: new Map() };
    },
    flowParts: async (key: string) => {
      built.push(key);
      return { keys: [], values: {}, notes: null };
    },
    tasks: async (key: string) => {
      tasked.push(key);
      return { section: sections[key] ?? {}, notes: new Map() };
    },
  } as unknown as RunQueriesService;
  return { service, built, tasked };
}

/** A runs service whose `flowWithNotes` throws the error given: a run that is unknown, or a read that breaks. */
export function runsThrowing(error: Error): RunQueriesService {
  return {
    flowWithNotes: async () => {
      throw error;
    },
  } as unknown as RunQueriesService;
}

/** A runs service whose `flowWithNotes` gives the page of its key once the spec calls `release`, for a read still running. */
export function runsHeld() {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  const service = {
    flowWithNotes: async (key: string) => {
      await held;
      return { view: { key }, notes: new Map() };
    },
  } as unknown as RunQueriesService;
  return { service, release };
}

/** A Stats push whose watch ends once the spec calls `release`, for a read still running. */
export function statsHeld() {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  const push = { watch: () => held, forget: () => undefined } as unknown as StatsPush;
  return { push, release };
}

/** A Stats push whose watch throws the error given, for a read that breaks. */
export function statsThrowing(error: Error): StatsPush {
  return {
    watch: async () => {
      throw error;
    },
    forget: () => undefined,
  } as unknown as StatsPush;
}

/** A socket that joins any room and keeps what it is sent. */
export function clientOf(told: Array<[string, unknown]> = []) {
  return {
    rooms: new Set<string>(),
    join: async () => undefined,
    emit: (name: string, entry: unknown) => told.push([name, entry]),
    /** The rest of the room: the sockets that watched before. */
    to: () => ({ emit: () => undefined }),
  } as never;
}

/** The run list as the kept rows give it: only the keys and the parent links matter to a publish. */
export function rowsOf(runs: Array<{ key: string; parentKey?: string; state?: RunState }>) {
  return {
    read: jest.fn().mockResolvedValue({ view: { runs: runs.map(summaryOf) } }),
    update: jest.fn(async (changes: LiveChange[], _phases: PhaseTimes) => {
      const keys = changes.map((change) => change.key);
      const wanted = new Set(keys);
      for (const run of runs) if (wanted.has(run.key) && run.parentKey) wanted.add(run.parentKey);
      return { rows: runs.filter((run) => wanted.has(run.key)).map(summaryOf), removed: [], read: keys };
    }),
  };
}

/** A run row with the fields the counts read. */
export function summaryOf(row: { key: string; parentKey?: string; state?: RunState }) {
  return { title: '', name: '', state: 'working', createdAt: '2026-01-01T00:00:00Z', ...row };
}

/** A server with `connected` sockets, and the rooms with a socket in them. */
export function serverOf(
  connected: number,
  watchedRooms: string[],
  sent: Array<{ room: string; entry: unknown }> = [],
) {
  return {
    emit: jest.fn(),
    sockets: {
      sockets: new Map(Array.from({ length: connected }, (_, n) => [`socket-${n}`, {}])),
      adapter: { rooms: new Map(watchedRooms.map((name) => [name, new Set(['socket'])])) },
    },
    to: (room: string) => ({ emit: (_name: string, entry: unknown) => sent.push({ room, entry }) }),
  } as unknown as LiveGateway['server'];
}
