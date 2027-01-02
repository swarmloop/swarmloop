import { SUBTASKS_KIND } from '../../../contract/steps/subtask';
import type { DocumentRepository } from '../../../history/documents/document.repository';

/** The versions of an epic's task list, oldest first, as `DocumentRepository.revisionsOfKind` gives them. */
type Revisions = { body: string; createdAt: string }[];

/**
 * What the settle time of an epic's parts reads (the stored versions of the task list), loaded for many epics at once. A read of an epic that is not loaded yet answers nothing and notes the epic in `missing`, so a
 * caller routes the epics once, loads what they missed with `load`, and routes only those again.
 */
export class SettleReads {
  private readonly asked = new Set<number>();
  private readonly revisions = new Map<number, Revisions>();

  constructor(private readonly documents: Pick<DocumentRepository, 'revisionsOfKindOf'>) {}

  /** The epics a read asked for before they were loaded. */
  get missing(): number[] {
    return [...this.asked].filter((id) => !this.revisions.has(id));
  }

  /** Loads the task list versions of the epics asked for, in one read. */
  async load(): Promise<void> {
    const ids = this.missing;
    const revisions = await this.documents.revisionsOfKindOf(ids, SUBTASKS_KIND);
    for (const id of ids) {
      this.revisions.set(id, revisions.get(id) ?? []);
    }
  }

  /** The versions of the task list of an epic, the one kind a settle time reads. */
  revisionsOfKind(runId: number, _kind: string): Promise<Revisions> {
    const revisions = this.revisions.get(runId);
    if (!revisions) this.asked.add(runId);
    return Promise.resolve(revisions ?? []);
  }
}
