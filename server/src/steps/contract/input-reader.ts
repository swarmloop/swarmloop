import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import type { RunReads } from '../../history/runs/reads/run-reads';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { Artifact } from './artifact';
import type { InputNeed, InputSpec, StepInput } from './step-contract';

/** The kinds of the spec's entries that pass `keep`, each once, in the order of the spec. */
export function declaredKinds(spec: InputSpec, keep: (entry: InputSpec[string]) => boolean = () => true): string[] {
  return [
    ...new Set(
      Object.values(spec)
        .filter(keep)
        .map((entry) => entry.artifact.kind),
    ),
  ];
}

/**
 * What a step's start read: its run row and the latest body of each kind it asked for. It belongs to one step and one
 * call, and answers the step's questions about its inputs without another query.
 */
export class HeldInputs {
  constructor(
    readonly run: RunEntity | null,
    private readonly bodies: ReadonlyMap<string, string>,
  ) {}

  /** True when a document of the kind is stored. An empty one counts. */
  has(kind: string): boolean {
    return this.bodies.has(kind);
  }

  /** The latest body of the kind, or null when none is stored. */
  body(kind: string): string | null {
    return this.bodies.get(kind) ?? null;
  }

  /** The first kind of an entry of this need that has no document, or null. A stored empty document counts as present. */
  missing(spec: InputSpec, need: InputNeed): string | null {
    const entry = Object.values(spec).find((item) => item.need === need && !this.has(item.artifact.kind));
    return entry ? entry.artifact.kind : null;
  }

  /** Every input that is not `late`, parsed by its codec in the order of the spec. An absent `run` input fails the visit. */
  inputs<S extends InputSpec>(spec: S): StepInput<S> {
    const input: Record<string, unknown> = {};
    for (const [name, entry] of Object.entries(spec)) {
      if (entry.late) {
        continue;
      }
      const body = this.body(entry.artifact.kind);
      const value = body === null ? null : entry.artifact.parse(body);
      if (value === null && entry.need === 'run') {
        throw new SwarmloopError(`${entry.artifact.kind} is missing`, { code: ERROR_CODES.INPUT_MISSING });
      }
      input[name] = value;
    }
    return input as StepInput<S>;
  }
}

/** Loads the documents a step declares, parsed by the codec of their artifact. */
export class InputReader {
  constructor(private readonly documents: DocumentRepository) {}

  /** The run row, then the latest body of each kind, in two queries. */
  async hold(runs: Pick<RunReads, 'findRun'>, key: string, kinds: readonly string[]): Promise<HeldInputs> {
    const run = await runs.findRun(key);
    return new HeldInputs(run, await this.documents.latestBodiesOf(key, kinds));
  }

  /** The latest body of each kind of a run the step already holds, in one query. */
  async holdOf(run: RunEntity, kinds: readonly string[]): Promise<HeldInputs> {
    return new HeldInputs(run, await this.documents.latestBodiesOf(run.key, kinds));
  }

  /** The latest stored value, or null when nothing is stored. */
  async reread<T>(key: string, artifact: Artifact<T>): Promise<T | null> {
    const body = await this.documents.latestBody(key, artifact.kind);
    return body === null ? null : artifact.parse(body);
  }

  /** True when a document of `artifact` is stored and no document of `since` is newer than it. */
  async newer(key: string, artifact: Artifact<unknown>, since: Artifact<unknown>): Promise<boolean> {
    const latest = await this.documents.latestDocument(key, artifact.kind);
    if (!latest) {
      return false;
    }
    const earlier = await this.documents.latestDocument(key, since.kind);
    return !earlier || earlier.id < latest.id;
  }
}
