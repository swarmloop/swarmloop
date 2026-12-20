import type { StepEvent } from '@contract/steps/step-events';
import { commandLine } from '@contract/steps/command-line';
import { httpAction } from './http-action';
import type { AgentWork, TranscriptItem } from './model';

type Started = Extract<StepEvent, { kind: 'command.started' }>;
type Finished = Extract<StepEvent, { kind: 'command.finished' }>;
type Tool = Extract<StepEvent, { kind: 'agent.tool' }>;
type Call = Extract<StepEvent, { kind: 'http.call' }>;

/** What an action row is: a command, a search, a read, an edit or an HTTP call. */
export type ActionKind = 'run' | 'search' | 'read' | 'edit' | 'call';

/** How an action went. A row shows it as a mark with this word. */
export type ActionState = 'ok' | 'failed' | 'running' | 'unfinished';

/** What a row opens into. */
export type ActionOpening =
  | { type: 'command'; event: Started; end: Finished | null }
  | { type: 'tool'; event: Tool }
  | { type: 'call'; event: Call }
  | { type: 'git'; reads: number };

/** One action of the step on one line. */
export interface ActionRow {
  row: 'action';
  key: string;
  action: ActionKind;
  /** The command or file, on one line. */
  line: string;
  /** The ISO time the action started. */
  at: string;
  /** How long it took. Null while it runs. */
  durationMs: number | null;
  state: ActionState;
  /** The lines an edit added and removed, when its result says so. */
  change: { added: number; removed: number } | null;
  opens: ActionOpening;
}

/** Reads and searches that follow each other, as one line. */
export interface FoldedRow {
  row: 'fold';
  key: string;
  line: string;
  at: string;
  durationMs: number;
  reads: number;
  searches: number;
  rows: ActionRow[];
}

/** A line of the agent's own words. */
export interface NoteRow {
  row: 'note';
  key: string;
  at: string;
  text: string;
  /** The text is only the first part of the message, and the whole is in its exchange. */
  shortened: boolean;
}

/** Any other card of the transcript: an input, a problem, a handoff, the agent's launch, the end of an attempt. */
export interface CardRow {
  row: 'card';
  key: string;
  item: TranscriptItem;
}

export type OutputRow = ActionRow | FoldedRow | NoteRow | CardRow;

/** What the runtimes call their tools, by the lower-cased label. A label not listed here reads as a command. */
const TOOL_ACTIONS: Record<string, ActionKind> = {
  read: 'read',
  view: 'read',
  notebookread: 'read',
  grep: 'search',
  glob: 'search',
  search: 'search',
  websearch: 'search',
  edit: 'edit',
  multiedit: 'edit',
  write: 'edit',
  notebookedit: 'edit',
  apply_patch: 'edit',
};

const CHANGE = /\+(\d+)\s+[-−](\d+)/;

function changeOf(tool: Tool): ActionRow['change'] {
  const found = CHANGE.exec(`${tool.resultLine} ${tool.detail ?? ''}`);
  return found ? { added: Number(found[1]), removed: Number(found[2]) } : null;
}

function commandRow(item: TranscriptItem, event: Started): ActionRow {
  const end = item.end;
  const failed = end !== null && ((end.exitCode !== 0 && !end.answer) || end.timedOut || end.cancelled);
  return {
    row: 'action',
    key: event.eventId,
    action: 'run',
    line: commandLine(event),
    at: event.occurredAt,
    durationMs: end?.durationMs ?? null,
    state: end === null ? 'running' : failed ? 'failed' : 'ok',
    change: null,
    opens: { type: 'command', event, end },
  };
}

function toolRow(event: Tool): ActionRow {
  const action = TOOL_ACTIONS[event.tool.toLowerCase()] ?? 'run';
  return {
    row: 'action',
    key: event.eventId,
    action,
    line: event.target,
    at: event.occurredAt,
    durationMs: event.status === 'unfinished' ? null : event.durationMs,
    state: event.status,
    change: action === 'edit' ? changeOf(event) : null,
    opens: { type: 'tool', event },
  };
}

function callRow(event: Call): ActionRow {
  return {
    row: 'action',
    key: event.eventId,
    action: 'call',
    line: httpAction(event.method, event.url),
    at: event.occurredAt,
    durationMs: event.durationMs,
    state: 'ok',
    change: null,
    opens: { type: 'call', event },
  };
}

function gitRow(item: TranscriptItem, reads: number): ActionRow {
  return {
    row: 'action',
    key: item.event.eventId,
    action: 'read',
    line: `${reads} git ${reads === 1 ? 'read' : 'reads'}`,
    at: item.event.occurredAt,
    durationMs: null,
    state: 'ok',
    change: null,
    opens: { type: 'git', reads },
  };
}

/** The row of one item: an action when it is a command, a call or a run of git reads that went well, else its card. */
function rowOf(item: TranscriptItem): OutputRow {
  const { event } = item;
  if (item.problem === null) {
    if (item.reads !== undefined) {
      return gitRow(item, item.reads);
    }
    if (event.kind === 'command.started') {
      return commandRow(item, event);
    }
    if (event.kind === 'http.call') {
      return callRow(event);
    }
  }
  return { row: 'card', key: event.eventId, item };
}

function workRow(work: AgentWork): OutputRow {
  if (work.kind === 'agent.tool') {
    return toolRow(work);
  }
  return {
    row: 'note',
    key: work.eventId,
    at: work.occurredAt,
    text: work.text,
    shortened: work.chars > work.text.length,
  };
}

const times = (count: number): string => (count === 1 ? 'once' : count === 2 ? 'twice' : `${count} times`);

/** The name of a file or pattern a read or search names: the last part of its path. */
const nameOf = (target: string): string => target.split('/').filter(Boolean).at(-1) ?? target;

function foldLine(reads: number, searches: number, names: string[]): string {
  const read = reads > 0 ? `Read ${reads} ${reads === 1 ? 'file' : 'files'}` : '';
  const searched = searches > 0 ? `${reads > 0 ? 'searched' : 'Searched'} ${times(searches)}` : '';
  return `${[read, searched].filter(Boolean).join(' and ')}: ${names.join(', ')}`;
}

function fold(rows: ActionRow[]): FoldedRow {
  const reads = rows.filter((row) => row.action === 'read').length;
  const searches = rows.length - reads;
  const names = [...new Set(rows.map((row) => nameOf(row.line)))];
  return {
    row: 'fold',
    key: rows[0].key,
    line: foldLine(reads, searches, names),
    at: rows[0].at,
    durationMs: rows.reduce((sum, row) => sum + (row.durationMs ?? 0), 0),
    reads,
    searches,
    rows,
  };
}

/** A read or search of the agent: the only actions that fold. */
function foldable(row: OutputRow): row is ActionRow {
  return row.row === 'action' && row.opens.type === 'tool' && (row.action === 'read' || row.action === 'search');
}

/** Reads and searches next to each other become one line. A single one stays as it is. */
function foldRuns(rows: OutputRow[]): OutputRow[] {
  const folded: OutputRow[] = [];
  let pending: ActionRow[] = [];
  const flush = (): void => {
    folded.push(...(pending.length > 1 ? [fold(pending)] : pending));
    pending = [];
  };
  for (const row of rows) {
    if (foldable(row)) {
      pending.push(row);
    } else {
      flush();
      folded.push(row);
    }
  }
  flush();
  return folded;
}

/**
 * The rows of one attempt, in the order the events happened. A command, a call and each tool call of an agent is an
 * action, a message of the agent is a note, and every other item stays a card. The launch of an agent is a card that
 * its tool calls and messages follow. Reads and searches that follow each other fold into one line.
 */
export function outputRows(items: TranscriptItem[]): OutputRow[] {
  const placed = items.flatMap((item) => [
    { seq: item.event.seq, row: rowOf(item) },
    ...(item.bubble?.work.map((work) => ({ seq: work.seq, row: workRow(work) })) ?? []),
  ]);
  return foldRuns(placed.sort((a, b) => a.seq - b.seq).map(({ row }) => row));
}
