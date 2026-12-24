import type { ConversationView } from '../../../contract/backlog/plan-chat';
import type { LiveChange } from '../../../live/change';
import type { WatchDefinition } from '../../../live/watch-registry';
import { CONVERSATION_SOURCES, conversationFrom, type ConversationSources, type PageViewReads } from '../page-views';
import { layDocuments, namedDocuments, partWatch, stateMoves } from './part-watch';

/** What the conversation watch reads: the whole sources first, then the part a change names. */
type ConversationReads = Pick<
  PageViewReads,
  'conversation' | 'documents' | 'listedRow' | 'stateOf' | 'parentKeyOf' | 'replying'
>;

/** The sources with what the changes name read and laid over them; a source no change names is not read. */
async function apply(
  reads: ConversationReads,
  key: string,
  kept: ConversationSources,
  changes: readonly LiveChange[],
): Promise<ConversationSources> {
  const ranged = changes.some((change) => change.kind === 'run' || change.kind === 'removed');
  const run = ranged ? await reads.listedRow(key) : kept.run;
  const documents = layDocuments(
    kept.documents,
    await namedDocuments(reads.documents, run.id, CONVERSATION_SOURCES, changes),
    CONVERSATION_SOURCES,
  );
  return {
    run,
    documents,
    state: stateMoves(changes) ? await reads.stateOf(run, documents) : kept.state,
    parentKey: ranged ? await reads.parentKeyOf(run) : kept.parentKey,
  };
}

/** The watched conversation of a run: moved by what the conversation is built from, each change reading only the part it names. */
export function conversationWatch(reads: ConversationReads): WatchDefinition {
  return partWatch<ConversationSources, ConversationView>({
    sources: CONVERSATION_SOURCES,
    first: (key) => reads.conversation(key),
    apply: (key, kept, changes) => apply(reads, key, kept, changes),
    view: (key, kept) => conversationFrom(kept, reads.replying(key)),
  });
}
