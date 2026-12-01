import type { FlowView } from '../api';
import type { LiveBacklog } from '../backlog/chat';
import type { DoneLatelyItem } from './overview/done';
import type { OverviewRange, OverviewView } from './overview/period';
import type { RunChange, RunsPage } from './run-list';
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

export interface LiveLog {
  key: string;
  step: string;
  body: string;
  /** The index of the check command the body belongs to. Only the checks step sets it. */
  command?: number;
  samples?: LiveSample[];
  usage?: LiveUsage;
}

/** The last event a step appended; the client reads what is new with `after`. */
export interface LiveEvents {
  key: string;
  step: string;
  seq: number;
}

/** A run's spend, tokens and peaks as totals (stored plus open), sent apart from the run page. The client replaces numbers, never adds. */
export interface LiveRunUsage {
  key: string;
  tokens: number;
  usd: number;
  cpuPeak: number;
  memPeak: number;
  /** Set only on a run with subtask runs. */
  epic?: { usd: number; durationMs: number };
}

/** A command of no run has ended; its actor reads the outcome with `GET /commands/:id`. */
export interface LiveCommand {
  commandId: string;
  state: 'succeeded' | 'failed';
}

/** Type aliases, not interfaces: socket.io's EventsMap needs an index signature that interfaces lack. */
export type ServerToClientEvents = {
  runs: (page: RunsPage) => void;
  run: (change: RunChange) => void;
  flow: (view: FlowView) => void;
  log: (entry: LiveLog) => void;
  events: (entry: LiveEvents) => void;
  server: (state: ServerState) => void;
  backlog: (entry: LiveBacklog) => void;
  usage: (entry: LiveRunUsage) => void;
  done: (items: DoneLatelyItem[]) => void;
  /** The Overview for the range the socket asked for; sent when it differs from the last one sent. */
  overview: (view: OverviewView) => void;
  command: (entry: LiveCommand) => void;
};

export type ClientToServerEvents = {
  watch: (key: string) => void;
  /** The range and time zone offset (`getTimezoneOffset()`) of the Overview the client shows; null when it shows none any more. */
  overview: (query: { range: OverviewRange; tz: number } | null) => void;
};
