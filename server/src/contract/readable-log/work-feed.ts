import { LogWriter } from './readable-log';
import type { Block } from './readable-log';
import type { LogEventReader } from './events';

/** One thing the agent did: a tool call, or a stretch of its own text. */
export type AgentWork =
  | {
      kind: 'tool';
      tool: string;
      target: string;
      status: 'ok' | 'failed' | 'unfinished';
      durationMs: number;
      resultLine: string;
      /** The first line of a failed shell call's output. Not redacted here. */
      errorLine?: string;
      /** The call's full outcome. Empty while the call is unfinished. */
      output: string;
      /** The call as the raw view shows it, set when it differs from the target field. */
      detail?: string;
    }
  | { kind: 'message'; text: string }
  /** A block the raw view shows that is neither: thinking, a result (only its unsaid text), a notice, the end line. */
  | { kind: 'block'; block: 'thinking' | 'result' | 'notice' | 'status' | 'other'; type: string; text: string };

/** The first line of a failed command's output that says more than its exit code. */
function errorLineOf(outcome: string): string {
  const line = outcome.split('\n').find((text) => text.trim() !== '' && !/^\s*(?:exit|exit code) \d+\s*$/i.test(text));
  return line?.trim() ?? '';
}

const NOTICE_TYPES = ['note', 'error', 'turn.failed'];

function blockKind(type: string): Extract<AgentWork, { kind: 'block' }>['block'] {
  if (type === 'thinking' || type === 'result' || type === 'status') {
    return type;
  }
  return NOTICE_TYPES.includes(type) ? 'notice' : 'other';
}

function workOf(block: Block, roots: string[]): AgentWork {
  const call = block.call;
  if (!call) {
    return block.type === 'assistant'
      ? { kind: 'message', text: block.text }
      : { kind: 'block', block: blockKind(block.type), type: block.type, text: block.text };
  }
  const target = roots.reduce((text, root) => text.split(`${root.replace(/\/$/, '')}/`).join(''), call.detail);
  const first = call.outcome.split('\n').find((line) => line.trim() !== '') ?? '';
  const shell = block.type === 'shell';
  const errorLine = shell && call.done && call.failed ? errorLineOf(call.outcome) : '';
  return {
    kind: 'tool',
    tool: block.type,
    target,
    status: !call.done ? 'unfinished' : call.failed ? 'failed' : 'ok',
    durationMs: Math.round(call.closedAt - call.openedAt),
    resultLine: shell && call.done ? `exit ${call.exit ?? (call.failed ? 1 : 0)}` : first.trim(),
    output: call.done ? call.outcome : '',
    ...(call.detail === target ? {} : { detail: call.detail }),
    ...(errorLine === '' ? {} : { errorLine }),
  };
}

/** Reads an agent stream as it arrives and hands out its work in order. The same parsers as `logMessages`. */
export class AgentWorkFeed {
  private readonly writer: LogWriter;
  private partial = '';

  /** `roots` are the directories a path is shown relative to. */
  constructor(
    private readonly roots: string[],
    read: LogEventReader,
    now: () => number,
  ) {
    this.writer = new LogWriter(read, now);
  }

  /** The work that a chunk of output settled. */
  push(chunk: string): AgentWork[] {
    const lines = (this.partial + chunk).split('\n');
    this.partial = lines.pop() ?? '';
    lines.forEach((line) => this.writer.add(line));
    return this.take(false);
  }

  /** The rest: an unfinished tool is handed out as it stands. */
  finish(): AgentWork[] {
    this.writer.add(this.partial);
    this.partial = '';
    return this.take(true);
  }

  private take(final: boolean): AgentWork[] {
    return this.writer.settled(final).map((block) => workOf(block, this.roots));
  }
}
