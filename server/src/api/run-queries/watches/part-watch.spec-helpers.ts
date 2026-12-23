import type { DocumentEntity } from '../../../history/entities';
import type { DocumentReads } from './part-watch';

/** A document of run 7 as the repository stores it. */
export function storedDocument(id: number, kind: string, body = `body ${id}`): DocumentEntity {
  return { id, kind, body, runId: 7, createdAt: '2026-01-01T00:00:00.000Z' } as DocumentEntity;
}

/** The reads of documents over some stored ones, each ask written to `asked`. */
export function recordedDocuments(stored: DocumentEntity[], asked: string[]): DocumentReads {
  return {
    documentsByIds: async (_runId, ids) => {
      asked.push(`ids ${ids.join(',')}`);
      return stored.filter((one) => ids.includes(one.id));
    },
    latestDocuments: async (_runIds, kinds) => {
      asked.push(`latest ${kinds.join(',')}`);
      return kinds.flatMap((kind) => stored.filter((one) => one.kind === kind).slice(-1));
    },
    documentsOfKinds: async (_runId, kinds) => {
      asked.push(`every ${kinds.join(',')}`);
      return stored.filter((one) => kinds.includes(one.kind));
    },
  };
}
