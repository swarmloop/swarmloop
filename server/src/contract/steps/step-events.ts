import type { StepName } from './steps';

/** What every event carries. `runId` is the numeric id of the run. */
interface StepEventBase {
  payloadVersion: 1;
  eventId: string;
  runId: number;
  attemptId: string;
  step: StepName;
  seq: number;
  occurredAt: string;
  parentSpanId: string | null;
}

interface CommandStart {
  spanId: string;
  actor: 'server' | 'agent';
  repo: string;
  /** Relative to the root of the server. */
  cwd: string;
  executable: string;
  args: string[];
}

interface CommandEnd {
  spanId: string;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  timedOut: boolean;
  cancelled: boolean;
  /** Set when the call ended with an exit code that is an answer, not a failure. Events recorded before it have none. */
  answer?: true;
  /** The whole output the caller passed, redacted. Null when there is none to show. */
  output: string | null;
  /** Lines the command printed that output does not hold; set only when positive. */
  omittedLines?: number;
}

interface AgentProfileSummary {
  runtime: string;
  model: string;
  mode: string;
  tools: 'none' | 'read' | 'plan' | 'write';
  timeLimitMs: number;
  session: 'resume' | 'fresh';
}

interface AgentLaunch {
  runtime: string;
  model: string;
  tools: 'none' | 'read' | 'plan' | 'write';
  chatId: string | null;
  resumed: boolean;
}

/** `reason` is null when the chat goes on. */
interface SessionChange {
  session: 'same chat' | 'new chat';
  runtime: string;
  model: string;
  reason: 'runtime changed' | 'no stored chat' | 'fresh by step policy' | 'replay' | 'chat state removed' | null;
}

/** One check of a commit that the pipeline step watched. */
export interface AttemptCheck {
  name: string;
  /** The app or workflow that made it. */
  app: string;
  status: 'success' | 'failed' | 'canceled' | 'running' | 'manual' | 'skipped';
  durationMs: number;
  url: string;
  summary: string;
  /** False when the check does not make the branch's state; a missing value (an older event) reads as counted. */
  counts?: boolean;
  annotations: { path: string; line: number; level: string; title: string; message: string }[];
}

/** What an attempt did, beyond its result line. */
export interface AttemptFacts {
  /** The checks result, a reviewer's decision, the merge request URL or the job results, one per line. */
  details?: string[];
  /** Every check of the commit, from the pipeline step. */
  checks?: AttemptCheck[];
}

/** The part of an event that depends on its kind. */
export type StepEventBody =
  | {
      kind: 'input.received';
      name: string;
      inputKind: string;
      documentId: number | 'absent';
      summary: string;
      meta?: string;
    }
  | {
      kind: 'agent.tool';
      tool: string;
      target: string;
      status: 'ok' | 'failed' | 'unfinished';
      durationMs: number;
      resultLine: string;
      /** The first line of a failed shell call's output, redacted. */
      errorLine?: string;
      /** The call as the raw log view shows it, when it differs from the target field. */
      detail?: string;
    }
  | {
      kind: 'agent.loop_hint';
      command: string;
      errorLine: string;
      count: number;
      /** Set on the record that ends the step. */
      ended?: true;
    }
  | { kind: 'agent.message'; text: string; chars: number }
  /** A block the raw log view shows that is neither a message nor a tool call. A final result is `result`; the process end line is `status`. */
  | {
      kind: 'agent.block';
      block: 'thinking' | 'result' | 'notice' | 'status' | 'other';
      type: string;
      text: string;
    }
  /** A relaunch in the same chat. */
  | { kind: 'agent.relaunched'; reason: string; chatId: string }
  // Only rows written before f109 carry this kind; the server no longer writes it.
  | { kind: 'host.suspended'; durationMs: number }
  /** The model supports a lower level than the one wanted, so the agent ran at `level`. */
  | { kind: 'agent.effort_capped'; model: string; level: string; wanted: string; text: string }
  | {
      kind: 'agent.limited';
      runtime: string;
      window?: string;
      /** UTC, ISO 8601. */
      resetsAt?: string;
      /** The agent that took over, `runtime:model`. Absent when none was left and the run waits. */
      continuedWith?: string;
      /** When a waiting run goes on by itself, UTC, ISO 8601. */
      resumesAt?: string;
      text: string;
    }
  | { kind: 'activity.started'; spanId: string; title: string }
  | {
      kind: 'activity.finished';
      spanId: string;
      title: string;
      result: string;
      failed: boolean;
      durationMs: number;
    }
  | { kind: 'attempt.started'; stepKind: 'agent' | 'server'; agent: AgentProfileSummary | null }
  | { kind: 'attempt.finished'; route: string; summary: string; facts?: AttemptFacts }
  | { kind: 'attempt.interrupted'; route: string; summary: string }
  | ({ kind: 'command.started' } & CommandStart)
  | ({ kind: 'command.finished' } & CommandEnd)
  | { kind: 'http.call'; method: string; url: string; statusCode: number | null; durationMs: number }
  | ({ kind: 'agent.launched' } & AgentLaunch)
  | ({
      kind: 'agent.finished';
      killReason: string | null;
      tokensIn: number;
      tokensOut: number;
      usd: number;
    } & AgentLaunch)
  | { kind: 'artifact.produced'; artifactKind: string; documentId: number; summary: string }
  | {
      kind: 'issue.opened';
      issueId: string;
      source: string;
      title: string;
      /** The first line of the body, and the step the issue went back to. */
      line?: string;
      returnedTo?: StepName | null;
    }
  | {
      kind: 'handoff.sent';
      handoffId: number;
      targetStep: StepName | null;
      artifactKinds: string[];
      issueIds: string[];
      /** One line for each document passed on. */
      summaries?: string[];
    }
  | { kind: 'handoff.received'; handoffId: number; issueIds: string[]; from?: string }
  | { kind: 'issue.resolved'; issueId: string; evidence: string }
  | ({ kind: 'session.changed' } & SessionChange)
  | {
      kind: 'context.manifest';
      sections: { heading: string; size: number }[];
      /** Files the agent got by reference, as paths inside the sandbox. */
      artifacts: string[];
      cut: { what: string; size: number }[];
    };

export type StepEvent = StepEventBase & StepEventBody;

/** An event as it is recorded, before the log gives it its seq. */
export type StepEventDraft = Omit<StepEventBase, 'seq'> & StepEventBody;

export type StepEventKind = StepEvent['kind'];

export interface StepEventPage {
  events: StepEvent[];
  /** The `seq` to pass as `after` for the next page, or null when this one is the last. */
  next: number | null;
}
