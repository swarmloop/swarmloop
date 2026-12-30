import { AsyncLocalStorage } from 'async_hooks';
import { createHash } from 'crypto';

export type OperationKind = 'request' | 'live' | 'pass' | 'status change' | 'visit end' | 'planner turn' | 'step';

/** One statement an operation sent. Its values are kept only as a digest, so equal values compare without being held. */
export interface StatementRecord {
  text: string;
  valuesKey: string;
  rows: number;
  /** True when a status change or a visit end inside the operation sent it: that one is judged by its own budget. */
  judgedApart: boolean;
}

/** What an operation did, handed once to every listener when it ends. */
export interface OperationReport {
  kind: OperationKind;
  name: string;
  statements: StatementRecord[];
  /** The runs or repositories the operation really changed, each once. */
  changed: string[];
  /** The repositories a checks report look took, each once. */
  looked: string[];
  /** The checks reports the operation sent, by their key, each once. */
  reported: string[];
  /** The tuning runs whose flaky logs were read, each once. */
  tuned: string[];
}

/** What an operation can note about its own work: each kind has its own list in the report. */
type NoteKind = 'changed' | 'looked' | 'reported' | 'tuned';

interface Operation {
  /** Names the operation again, for one that learns its name after it started (a request, once routing has resolved). */
  rename(name: string): void;
}

/** A statement as the database door saw it. */
interface StatementInput {
  text: string;
  values: unknown;
  rows: number;
}

class OpenOperation implements Operation {
  ended = false;
  statements: StatementRecord[] = [];
  notes: Record<NoteKind, string[]> = { changed: [], looked: [], reported: [], tuned: [] };

  constructor(
    readonly kind: OperationKind,
    public name: string,
  ) {}

  rename(name: string): void {
    this.name = name;
  }
}

/** The operations open where a statement was sent, outermost first. */
type OperationCapture = readonly OpenOperation[];

type Listener = (report: OperationReport) => void;

const storage = new AsyncLocalStorage<OperationCapture>();
const listeners = new Set<Listener>();

/** The kinds that are judged apart: what they send does not count to the operation around them. */
const APART_KINDS: readonly OperationKind[] = ['status change', 'visit end', 'planner turn'];

/**
 * Runs `fn` inside a new operation. An operation started inside another counts to both. When `fn` ends, the report
 * goes once to every listener, and the operation counts nothing more, also in a timer it left behind.
 */
export async function inOperation<T>(
  spec: { kind: OperationKind; name: string },
  fn: (operation: Operation) => Promise<T>,
): Promise<T> {
  const operation = new OpenOperation(spec.kind, spec.name);
  try {
    return await storage.run([...(storage.getStore() ?? []), operation], () => fn(operation));
  } finally {
    operation.ended = true;
    const { kind, name, statements, notes } = operation;
    // A timer started inside keeps this operation in its context; it must not keep what the operation recorded.
    operation.statements = [];
    operation.notes = { changed: [], looked: [], reported: [], tuned: [] };
    for (const listener of listeners) {
      listener({ kind, name, statements, ...notes });
    }
  }
}

/** The operations open now, to be given to `recordStatement` when the statement is done. */
export function currentOperations(): OperationCapture {
  return storage.getStore() ?? [];
}

function valuesKeyOf(values: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(values);
  } catch {
    json = String(values);
  }
  return createHash('sha1')
    .update(json ?? '')
    .digest('hex');
}

/** Adds a statement to every operation of `capture` that has not ended. */
export function recordStatement(capture: OperationCapture, statement: StatementInput): void {
  if (capture.every((operation) => operation.ended)) {
    return;
  }
  const valuesKey = valuesKeyOf(statement.values);
  capture.forEach((operation, index) => {
    if (operation.ended) {
      return;
    }
    const judgedApart =
      !APART_KINDS.includes(operation.kind) &&
      capture.slice(index + 1).some((inner) => APART_KINDS.includes(inner.kind));
    operation.statements.push({ text: statement.text, valuesKey, rows: statement.rows, judgedApart });
  });
}

/** Adds `id` once to the list of `kind` of every open operation that has not ended. Outside an operation it does nothing. */
export function note(kind: NoteKind, id: string): void {
  for (const operation of storage.getStore() ?? []) {
    if (!operation.ended && !operation.notes[kind].includes(id)) {
      operation.notes[kind].push(id);
    }
  }
}

/** Notes that the current pass really changes the run or repository `id`. Outside an operation it does nothing. */
export function noteChanged(id: string): void {
  note('changed', id);
}

/** Calls `listener` with the report of every operation that ends. Returns the function that stops it. */
export function onOperationEnd(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
