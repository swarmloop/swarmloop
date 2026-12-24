import type { RunBriefView } from '../../../contract/views/run-brief';
import type { LiveChange } from '../../../live/change';
import type { WatchDefinition } from '../../../live/watch-registry';
import { BRIEF_SOURCES, briefViewFrom, type BriefSources, type PageViewReads } from '../page-views';
import { layDocuments, namedDocuments, partWatch, stateMoves } from './part-watch';

/** What the brief watch reads: the whole sources first, then the part a change names. */
type BriefReads = Pick<PageViewReads, 'brief' | 'documents' | 'runRow' | 'stateOf' | 'labelOf' | 'descriptionChangeOf'>;

/** The sources with what the changes name read and laid over them; a source no change names is not read. */
async function apply(
  reads: BriefReads,
  key: string,
  kept: BriefSources,
  changes: readonly LiveChange[],
): Promise<BriefSources> {
  // A save of a backlog task writes the planned run's row and names it only by a label change.
  const ranged = changes.some((change) => ['run', 'removed', 'label'].includes(change.kind));
  const run = ranged ? await reads.runRow(key) : kept.run;
  const documents = layDocuments(
    kept.documents,
    await namedDocuments(reads.documents, run.id, BRIEF_SOURCES, changes),
    BRIEF_SOURCES,
  );
  const state = ranged || stateMoves(changes) ? await reads.stateOf(run, documents) : kept.state;
  return {
    run,
    documents,
    state,
    label: changes.some((change) => change.kind === 'label') ? await reads.labelOf(run) : kept.label,
    change: state === kept.state ? kept.change : await reads.descriptionChangeOf(run, state),
  };
}

/** The watched brief and plan of a run: moved by what they are built from, each change reading only the part it names. */
export function briefWatch(reads: BriefReads): WatchDefinition {
  return partWatch<BriefSources, RunBriefView>({
    sources: BRIEF_SOURCES,
    first: (key) => reads.brief(key),
    apply: (key, kept, changes) => apply(reads, key, kept, changes),
    view: (_key, kept) => briefViewFrom(kept),
  });
}
