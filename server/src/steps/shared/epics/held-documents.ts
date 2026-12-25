import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { DocumentEntity } from '../../../history/entities';
import type { Artifact } from '../../contract/artifact';

/**
 * The newest document of each kind of one epic, read once for many epics. It answers the reads the implement routing
 * makes about that epic, so the one routing serves both a single run and many. It holds the documents of that epic
 * only, and the routing asks about no other run, so the run or key a read names is not looked at. `revisionsOfKind`
 * reads the stored versions, for the rare path that needs them.
 */
export class HeldDocuments {
  /** `held` is the epic's newest documents, oldest first, as `DocumentRepository.latestDocuments` gives them. */
  constructor(
    private readonly held: readonly DocumentEntity[],
    private readonly documents: Pick<DocumentRepository, 'revisionsOfKind'>,
  ) {}

  reread<T>(_key: string, artifact: Artifact<T>): Promise<T | null> {
    const found = this.newest(artifact.kind);
    return Promise.resolve(found ? artifact.parse(found.body) : null);
  }

  latestBody(_key: string, kind: string): Promise<string | null> {
    return Promise.resolve(this.newest(kind)?.body ?? null);
  }

  latestDocument(_key: string, kind: string): Promise<{ id: number; body: string; createdAt: string } | null> {
    const found = this.newest(kind);
    return Promise.resolve(found ? { id: found.id, body: found.body, createdAt: found.createdAt } : null);
  }

  latestCreatedAt(_key: string, kind: string): Promise<string | null> {
    return Promise.resolve(this.newest(kind)?.createdAt ?? null);
  }

  latestIds(_runId: number, kinds: string[]): Promise<Map<string, number>> {
    return Promise.resolve(new Map(this.ofKinds(kinds).map(({ kind, id }) => [kind, id])));
  }

  latestDocuments(_runIds: readonly number[], kinds: readonly string[]): Promise<DocumentEntity[]> {
    return Promise.resolve(this.ofKinds(kinds));
  }

  revisionsOfKind(runId: number, kind: string): Promise<{ body: string; createdAt: string }[]> {
    return this.documents.revisionsOfKind(runId, kind);
  }

  private newest(kind: string): DocumentEntity | undefined {
    return this.held.find((document) => document.kind === kind);
  }

  private ofKinds(kinds: readonly string[]): DocumentEntity[] {
    return this.held.filter((document) => kinds.includes(document.kind));
  }
}
