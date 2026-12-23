import { viewPartOf } from '../../../contract/views/live-parts';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { DocumentEntity } from '../../../history/entities';
import { isSpendOnly, type LiveChange, type WatchChange } from '../../../live/change';
import type { WatchDefinition } from '../../../live/watch-registry';
import { documentKinds, STATE_KINDS, touches, type PartSources } from '../flow-parts';

/** The reads of documents a watched view makes of the part a change names. */
export type DocumentReads = Pick<DocumentRepository, 'documentsByIds' | 'latestDocuments' | 'documentsOfKinds'>;

/** How a watched view is read from what it keeps: the whole of it first, then the part a change names. */
interface KeptReads<Query, Kept, View extends object> {
  /** Reads everything the view is built from. */
  first: (query: Query) => Promise<Kept>;
  /** Lays what the changes name over what the view is built from, reading only that part. */
  apply: (query: Query, kept: Kept, changes: readonly WatchChange[]) => Promise<Kept>;
  /** Builds the view from what it keeps, with no read of rows. */
  view: (query: Query, kept: Kept) => View;
}

/** How a view of one run is read, moved by a change and built, each from what it keeps. */
interface PartReads<Kept, View extends object> {
  /** What a change of the run moves: the watch heeds a change that touches it. */
  sources: PartSources;
  first: (key: string) => Promise<Kept>;
  apply: (key: string, kept: Kept, changes: readonly LiveChange[]) => Promise<Kept>;
  view: (key: string, kept: Kept) => View;
}

/** What a call of the watch keeps: the sources the view is built from and the view last sent. Held in place, so a change that sends nothing still moves the sources. */
interface Held<Kept, View> {
  kept: Kept;
  view: View;
}

/**
 * The calls of a watched view that keeps what it is built from: the whole view first, then, for each batch, only the
 * part its changes name is read and laid over the kept sources, and the keys of the view that differ are sent.
 */
export function keptWatch<Query, Kept, View extends object>(
  reads: KeptReads<Query, Kept, View>,
): Pick<WatchDefinition, 'first' | 'next' | 'whole'> {
  return {
    first: async (query) => {
      const kept = await reads.first(query as Query);
      const view = reads.view(query as Query, kept);
      const held: Held<Kept, View> = { kept, view };
      return { part: { view }, state: held };
    },
    next: async (query, _login, state, changes) => {
      const held = state as Held<Kept, View>;
      const kept = await reads.apply(query as Query, held.kept, changes);
      const view = reads.view(query as Query, kept);
      const part = viewPartOf(held.view, view);
      held.kept = kept;
      held.view = view;
      return part && { part, state: held };
    },
    whole: (state) => ({ view: (state as Held<Kept, View>).view }),
  };
}

function liveChanges(changes: readonly WatchChange[]): LiveChange[] {
  return changes.filter((change): change is LiveChange => change.kind !== 'event');
}

/** A watched view of one run, moved by the changes that touch what it is built from. */
export function partWatch<Kept, View extends object>(reads: PartReads<Kept, View>): WatchDefinition {
  return {
    ...keptWatch<string, Kept, View>({
      first: reads.first,
      apply: (key, kept, changes) => reads.apply(key, kept, liveChanges(changes)),
      view: reads.view,
    }),
    heeds: (changes: LiveChange[], _backlog, query) =>
      changes.some((change) => change.key === query && touches(reads.sources, change)),
    payload: (query, part) => ({ key: query, part }),
  };
}

type DocumentChange = Extract<LiveChange, { kind: 'document' }>;

/** True when the sources keep every document of the kind, not only the latest. */
function keepsEvery(sources: PartSources, kind: string): boolean {
  const { every, prefixes } = documentKinds([sources]);
  return every.includes(kind) || prefixes.some((prefix) => kind.startsWith(prefix));
}

/**
 * The documents the changes name, oldest first: a change with an id reads that document by it, a change without one
 * reads the latest document of its kind, or every document of a kind the sources keep every one of.
 */
export async function namedDocuments(
  documents: DocumentReads,
  runId: number,
  sources: PartSources,
  changes: readonly LiveChange[],
): Promise<DocumentEntity[]> {
  const named = changes.filter(
    (change): change is DocumentChange => change.kind === 'document' && touches(sources, change),
  );
  const ids = named.flatMap((change) => (change.id === undefined ? [] : [change.id]));
  const kinds = [...new Set(named.filter((change) => change.id === undefined).map((change) => change.document))];
  const every = kinds.filter((kind) => keepsEvery(sources, kind));
  const latest = kinds.filter((kind) => !every.includes(kind));
  const read = [
    ...(ids.length > 0 ? await documents.documentsByIds(runId, ids) : []),
    ...(latest.length > 0 ? await documents.latestDocuments([runId], latest) : []),
    ...(every.length > 0 ? await documents.documentsOfKinds(runId, every, []) : []),
  ];
  return read.sort((left, right) => left.id - right.id);
}

/** The documents held with the named ones laid over them: a kind of which the sources keep the latest is replaced, any other kind is added to. */
export function layDocuments(
  held: readonly DocumentEntity[],
  named: readonly DocumentEntity[],
  sources: PartSources,
): DocumentEntity[] {
  let laid = [...held];
  for (const document of named) {
    const adds = keepsEvery(sources, document.kind);
    if (!adds && laid.some((one) => one.kind === document.kind && one.id > document.id)) {
      continue;
    }
    laid = [...laid.filter((one) => one.id !== document.id && (adds || one.kind !== document.kind)), document];
  }
  return laid.sort((left, right) => left.id - right.id);
}

/** True when a change names a source of the run's state: a write of the run row but a spend, or a document the open items are read from. */
export function stateMoves(changes: readonly LiveChange[]): boolean {
  return changes.some(
    (change) =>
      (change.kind === 'run' && !isSpendOnly(change)) ||
      (change.kind === 'document' && STATE_KINDS.includes(change.document)),
  );
}
