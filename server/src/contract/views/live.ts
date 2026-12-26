import type { ConversationView } from '../backlog/plan-chat';
import type { RunBriefView } from './run-brief';
import type { FlowView, RemoteEntry, RemoteListView, RepositoryOwner, RunSummary, StatsView, StepView } from '../api';
import type { CommandView } from '../commands/command';
import type { LiveBacklog } from '../backlog/chat';
import type { BacklogFiguresView } from '../backlog/figures';
import type { ChecksView } from './stats';
import type { StepEvent } from '../steps/step-events';
import type { SignInView } from '../people/connections';
import type { RawLogEvent } from '../readable-log/raw-page';
import type { ListChanges } from './list-changes';
import type { DoneLatelyItem } from './overview/done';
import type { OverviewRange, OverviewView } from './overview/period';
import type { ReadinessPart } from './readiness';
import type { RunsPage, RunsQuery } from './run-list';
import type { ServerState } from '../states/server-pause';

export interface LiveUsage {
  tokensIn: number;
  tokensOut: number;
  usd: number;
}

export interface LiveSample {
  at: string;
  cpu: number;
  memory: number;
  source: string;
}

/** The text a log file got since the last part, and where it starts in the file (in characters). */
export interface LiveLogPart {
  key: string;
  step: string;
  /** The index of the check command the part belongs to. Only the checks step sets it. */
  command?: number;
  /** Where `text` starts in the log file, in bytes. A part at 0 starts the log over. */
  at: number;
  text: string;
  /** Only the samples taken since the last part. */
  samples?: LiveSample[];
  usage?: LiveUsage;
}

/**
 * A line of words shown in place of the log until its next part. A note without a body is an agent attempt's push: it
 * carries the samples taken since the last one and the usage so far, and no text, since agent output is not a log file.
 */
export interface LiveLogNote {
  key: string;
  step: string;
  command?: number;
  body?: string;
  /** Only the samples taken since the last push. */
  samples?: LiveSample[];
  /** The push of an attempt that begins: the samples held for the step start over. */
  restart?: boolean;
  usage?: LiveUsage;
}

export type LiveLog = LiveLogPart | LiveLogNote;

/** A view as a whole, or only the top-level keys whose value changed and the keys that are gone. */
export type ViewPart<T> = { view: T } | { changed: Partial<T>; removed: (keyof T)[] };

/** A list as a whole, only its changes, or the items added at the end of a list that only grows. */
export type ListPart<T> = { items: T[] } | ListChanges<T> | { appended: T[] };

/** The whole page of a run, or only the top-level parts of it that changed since the last one sent to the room. */
export type LiveFlow = { key: string } & ViewPart<FlowView>;

/** The rest of a remote list answer: everything but its repositories and owners. */
export type RemoteListRest = Omit<RemoteListView, 'repositories' | 'owners'>;

/** What a remote list watcher is sent: the repositories and the owners as lists by key, and the rest as a view part. */
export interface RemoteListPart {
  repositories?: ListPart<RemoteEntry>;
  owners?: ListPart<RepositoryOwner>;
  rest?: ViewPart<RemoteListRest>;
}

/** The key of a repository in a remote list: its host, owner and name. */
export const remoteEntryKey = (entry: RemoteEntry): string => `${entry.host}\u0000${entry.owner}\u0000${entry.name}`;

/** The key of an owner in a remote list: its host and login. */
export const remoteOwnerKey = (owner: RepositoryOwner): string => `${owner.host}\u0000${owner.login}`;

/** What a Stats watcher is sent: a part of the report for its days, or why the report could not be worked out. */
export type LiveStats = { days: number; part: ViewPart<StatsView> } | { days: number; failed: string };

/** The events a step appended, as the part of its step events read that adds them. */
export interface LiveEvents {
  key: string;
  step: string;
  part: ListPart<StepEvent>;
}

/** A command of no run has ended: the command read's answer, sent to its actor. */
export interface LiveCommand {
  commandId: string;
  part: ViewPart<CommandView>;
}

/** The acknowledgement of a watch: `answered` means a part was sent to the socket for it. */
export type WatchAck = { answered: boolean };

/** The callback a watch event gets last from a client that wants its acknowledgement. */
type WatchAcknowledge = (ack: WatchAck) => void;

/** Type aliases, not interfaces: socket.io's EventsMap needs an index signature that interfaces lack. */
export type ServerToClientEvents = {
  /** A watched run list view: the whole page first, then only the rows and the rest of the page that changed. */
  runs: (entry: { query: RunsQuery; rows?: ListPart<RunSummary>; page?: ViewPart<Omit<RunsPage, 'runs'>> }) => void;
  flow: (entry: LiveFlow) => void;
  log: (entry: LiveLog) => void;
  events: (entry: LiveEvents) => void;
  server: (entry: { part: ViewPart<ServerState> }) => void;
  backlog: (entry: LiveBacklog) => void;
  /** Done lately: the whole list on connect, then only the items that changed. */
  done: (part: ListPart<DoneLatelyItem>) => void;
  /** The Overview for the range the socket asked for; sent when it differs from the last one sent. */
  overview: (entry: { range: OverviewRange; part: ViewPart<OverviewView> }) => void;
  /** The Stats report for the days the socket asked for: the whole report first, then its changed parts; or why it could not be worked out. */
  stats: (entry: LiveStats) => void;
  command: (entry: LiveCommand) => void;
  /** A watched step view: the whole view first, then its changed parts. */
  step: (entry: { key: string; step: string; part: ViewPart<StepView> }) => void;
  /** A watched attempt's transcript: the whole list first, then the events appended. */
  transcript: (entry: { key: string; step: string; attempt: string; part: ListPart<RawLogEvent> }) => void;
  /** A watched run's conversation: the whole view first, then its changed parts. */
  conversation: (entry: { key: string; part: ViewPart<ConversationView> }) => void;
  /** A watched run's brief and plan: the whole view first, then its changed parts. */
  brief: (entry: { key: string; part: ViewPart<RunBriefView> }) => void;
  readiness: (entry: { part: ReadinessPart }) => void;
  figures: (entry: { tz: number; part: ViewPart<BacklogFiguresView> }) => void;
  /** A backlog's Checks and CI page: the whole view first, then its changed parts. */
  checks: (entry: { backlog: string; tz: number; part: ViewPart<ChecksView> }) => void;
  signIn: (entry: { id: string; session: string; part: ViewPart<SignInView> }) => void;
  remote: (entry: { part: RemoteListPart }) => void;
  /** A message the input door refused, answered to its sender only. */
  exception: (refusal: { status: 400; message: string }) => void;
};

export type ClientToServerEvents = {
  watch: (key: string, ack?: WatchAcknowledge) => void;
  /** The range and time zone offset (`getTimezoneOffset()`) of the Overview the client shows; null when it shows none any more. */
  overview: (query: { range: OverviewRange; tz: number } | null, ack?: WatchAcknowledge) => void;
  /** The days and time zone offset of the Stats the client shows; null when it shows none any more. */
  stats: (query: { days: number; tz: number } | null, ack?: WatchAcknowledge) => void;
  /** Every step view the client shows; an empty list stops them. */
  step: (queries: { key: string; step: string }[], ack?: WatchAcknowledge) => void;
  transcript: (query: { key: string; step: string; attempt: string } | null, ack?: WatchAcknowledge) => void;
  /** The key of the run whose conversation the client shows; null when it shows none any more. */
  conversation: (key: string | null, ack?: WatchAcknowledge) => void;
  /** The key of the run whose brief and plan the client shows; null when it shows none any more. */
  brief: (key: string | null, ack?: WatchAcknowledge) => void;
  readiness: (query: Record<string, never> | null, ack?: WatchAcknowledge) => void;
  figures: (query: { tz: number } | null, ack?: WatchAcknowledge) => void;
  /** The backlog (its name) and time zone offset of the Checks and CI page the client shows; null when it shows none any more. */
  checks: (query: { backlog: string; tz: number } | null, ack?: WatchAcknowledge) => void;
  signIn: (query: { id: string; session: string } | null, ack?: WatchAcknowledge) => void;
  remote: (query: Record<string, never> | null, ack?: WatchAcknowledge) => void;
  /** Every runs view the client shows; an empty list stops them. */
  runs: (queries: RunsQuery[], ack?: WatchAcknowledge) => void;
};
