import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';
import { relative } from 'path';
import type { StepEvent, StepEventBody, StepEventDraft } from '../../contract/steps/step-events';
import { isReadOnlyGit } from '../../contract/documents/git-reads';
import { markEntered } from './entered-marks';
import type { Clock } from '../clock';
import { inOperation } from '../runtime/operation';

/** Where the events of one attempt go. Writes run one after the other, in the order they were recorded. */
interface Sequence {
  tail: Promise<void>;
  /** Events held back to be written in front of the next write, so the start of a step and its first events share one. */
  held: StepEventDraft[];
}

interface StepEventScope {
  runId: number;
  attemptId: string;
  step: StepEvent['step'];
  /** The server root, which a command's cwd is made relative to. */
  root: string;
  clock: Clock;
  /** Stores an event, and the output of its tool call when it has one. It must not throw. */
  sink: (event: StepEventDraft, output?: string) => Promise<void>;
  /** Stores events recorded together with one write. Without it, they go one by one through `sink`. */
  sinkAll?: (events: StepEventDraft[]) => Promise<void>;
  sequence: Sequence;
  /** The activity the code runs in. Its events name it as their parent. */
  activitySpanId: string | null;
}

const storage = new AsyncLocalStorage<StepEventScope>();

/**
 * Runs `run` inside a scope and waits for its events to be written. The log gives them their `seq`. The step is an
 * operation that counts its queries, the writing of its events included.
 */
export async function runInStepScope<T>(
  scope: Omit<StepEventScope, 'sequence' | 'activitySpanId'>,
  run: () => Promise<T>,
): Promise<T> {
  markEntered(`step ${scope.step}`);
  const sequence: Sequence = { tail: Promise.resolve(), held: [] };
  const own = { ...scope, sequence, activitySpanId: null };
  return inOperation({ kind: 'step', name: `step ${scope.step}` }, async () => {
    try {
      return await storage.run(own, run);
    } finally {
      store(own, sequence.held.splice(0));
      await sequence.tail;
    }
  });
}

/**
 * Runs `fn` with what it records stored under `step`, in the same attempt, sink and order as the scope it runs in.
 * A reviewer's launch records under the reviewer's own step this way. Does nothing when `step` is the scope's step
 * or when there is no scope.
 */
export function withScopeStep<T>(step: string, fn: () => Promise<T>): Promise<T> {
  const scope = storage.getStore();
  // The log keeps a step as text, and a reviewer's step is not one of the flow's step names.
  return scope && scope.step !== step ? storage.run({ ...scope, step: step as StepEvent['step'] }, fn) : fn();
}

/** Wraps a callback so that what it records belongs to the step that is running now, even when a stream calls it later. */
export function bindToStepScope<Args extends unknown[]>(fn: (...args: Args) => void): (...args: Args) => void {
  return AsyncLocalStorage.bind(fn);
}

function draftOf(scope: StepEventScope, body: StepEventBody): StepEventDraft {
  return {
    payloadVersion: 1,
    eventId: randomUUID(),
    runId: scope.runId,
    attemptId: scope.attemptId,
    step: scope.step,
    occurredAt: scope.clock.iso(),
    parentSpanId: scope.activitySpanId,
    ...body,
  };
}

/** Queues the events after the ones already queued: with one write when the scope can, else one by one. */
function store(scope: StepEventScope, events: StepEventDraft[]): void {
  if (events.length === 0) {
    return;
  }
  const { sinkAll } = scope;
  scope.sequence.tail = scope.sequence.tail.then(async () => {
    if (sinkAll) {
      await sinkAll(events);
      return;
    }
    for (const event of events) {
      await scope.sink(event);
    }
  });
}

/** Records an event of the current step, with the output of its tool call beside it. Outside a scope it does nothing. */
export function recordStepEvent(body: StepEventBody, output?: string): void {
  const scope = storage.getStore();
  if (!scope) {
    return;
  }
  const event = draftOf(scope, body);
  if (output === undefined) {
    store(scope, [...scope.sequence.held.splice(0), event]);
    return;
  }
  store(scope, scope.sequence.held.splice(0));
  scope.sequence.tail = scope.sequence.tail.then(() => scope.sink(event, output));
}

/** Holds an event of the current step to be written in front of the next event, or when the step ends. */
export function holdStepEvent(body: StepEventBody): void {
  const scope = storage.getStore();
  if (scope) {
    scope.sequence.held.push(draftOf(scope, body));
  }
}

/** Records events of the current step that belong together, in their order, stored with one write when the scope can. */
export function recordStepEvents(bodies: StepEventBody[]): void {
  const scope = storage.getStore();
  if (scope) {
    store(scope, [...scope.sequence.held.splice(0), ...bodies.map((body) => draftOf(scope, body))]);
  }
}

/**
 * Runs `fn` as a named activity: the commands and events inside it name it as their parent.
 * `result` words what it came to. A throw finishes the activity as failed and goes on.
 */
export async function runActivity<T>(
  title: string,
  fn: () => Promise<T>,
  result: (value: T) => string = () => '',
): Promise<T> {
  const scope = storage.getStore();
  if (!scope) {
    return fn();
  }
  const spanId = randomUUID();
  const started = scope.clock.now();
  recordStepEvent({ kind: 'activity.started', spanId, title });
  const finish = (line: string, failed: boolean): void =>
    recordStepEvent({
      kind: 'activity.finished',
      spanId,
      title,
      result: line,
      failed,
      durationMs: scope.clock.now() - started,
    });
  try {
    const value = await storage.run({ ...scope, activitySpanId: spanId }, fn);
    finish(result(value), false);
    return value;
  } catch (error) {
    finish(`failed: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]}`, true);
    throw error;
  }
}

interface CommandSpec {
  actor: 'server' | 'agent';
  repo: string;
  /** Absolute. The event carries it relative to the root. */
  cwd: string;
  executable: string;
  args: string[];
  /** The exit codes that are an answer of this call, not a failure. */
  answers?: number[];
}

interface CommandOutcome {
  exitCode: number | null;
  signal?: string | null;
  timedOut?: boolean;
  cancelled?: boolean;
  /** What the command printed. The event keeps it whole, for a failure or a command that is not a read. */
  output?: string;
  /** Every line the command printed; can be more than `output` holds. */
  outputLines?: number;
}

function isAnswer(spec: CommandSpec, outcome: CommandOutcome): boolean {
  return (
    outcome.exitCode !== null &&
    !outcome.timedOut &&
    !outcome.cancelled &&
    Boolean(spec.answers?.includes(outcome.exitCode))
  );
}

function keptOutput(spec: CommandSpec, outcome: CommandOutcome): string | null {
  const failed =
    (outcome.exitCode !== 0 && !isAnswer(spec, outcome)) || Boolean(outcome.timedOut) || Boolean(outcome.cancelled);
  if (!outcome.output || (!failed && isReadOnlyGit(spec.executable, spec.args))) {
    return null;
  }
  return outcome.output.replace(/\s+$/, '') || null;
}

function omittedLinesOf(outcome: CommandOutcome, kept: string | null): { omittedLines?: number } {
  const omitted =
    kept === null || outcome.outputLines === undefined ? 0 : outcome.outputLines - kept.split('\n').length;
  return omitted > 0 ? { omittedLines: omitted } : {};
}

/** Records `command.started` and returns the function that records `command.finished`. Outside a scope both do nothing. */
export function startCommandSpan(spec: CommandSpec): (outcome: CommandOutcome) => void {
  const scope = storage.getStore();
  if (!scope) {
    return () => undefined;
  }
  const spanId = randomUUID();
  const started = scope.clock.now();
  recordStepEvent({
    kind: 'command.started',
    spanId,
    actor: spec.actor,
    repo: spec.repo,
    cwd: relative(scope.root, spec.cwd) || '.',
    executable: spec.executable,
    args: spec.args,
  });
  return (outcome) => {
    const output = keptOutput(spec, outcome);
    recordStepEvent({
      kind: 'command.finished',
      spanId,
      exitCode: outcome.exitCode,
      signal: outcome.signal ?? null,
      durationMs: scope.clock.now() - started,
      timedOut: outcome.timedOut ?? false,
      cancelled: outcome.cancelled ?? false,
      ...(isAnswer(spec, outcome) ? { answer: true as const } : {}),
      output,
      ...omittedLinesOf(outcome, output),
    });
  };
}
