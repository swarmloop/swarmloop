import { SUBTASKS_KIND } from '../../../contract/steps/subtask';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { SubtaskLine } from '../../../history/runs/subtasks/line';

/** The versions of an epic's task list, oldest first, as `DocumentRepository.revisionsOfKind` gives them. */
type Revisions = { body: string; createdAt: string }[];

/**
 * What the settle time of an epic's parts reads (a merged part's run, the stored versions of the task list), loaded for
 * many epics at once. A read of an epic that is not loaded yet answers nothing and notes the epic in `missing`, so a
 * caller routes the epics once, loads what they missed with `load`, and routes only those again.
 */
export class SettleReads {
  private readonly asked = new Set<number>();
  private readonly lines = new Map<number, SubtaskLine[]>();
  private readonly revisions = new Map<number, Revisions>();

  constructor(
    private readonly runs: Pick<RunRepository, 'children'>,
    private readonly documents: Pick<DocumentRepository, 'revisionsOfKindOf'>,
  ) {}

  /** The epics a read asked for before they were loaded. */
  get missing(): number[] {
    return [...this.asked].filter((id) => !this.lines.has(id));
  }

  /** Loads the parts and the task list versions of the epics asked for, in one read for each. */
  async load(): Promise<void> {
    const ids = this.missing;
    const lines = await this.runs.children(ids);
    const revisions = await this.documents.revisionsOfKindOf(ids, SUBTASKS_KIND);
    for (const id of ids) {
      this.lines.set(id, lines.get(id) ?? []);
      this.revisions.set(id, revisions.get(id) ?? []);
    }
  }

  findSubtask(parent: Pick<RunEntity, 'id'>, taskId: string): Promise<Pick<RunEntity, 'doneAt'> | null> {
    const lines = this.lines.get(parent.id);
    if (!lines) this.asked.add(parent.id);
    return Promise.resolve(lines?.find((line) => line.taskId === taskId) ?? null);
  }

  /** The versions of the task list of an epic, the one kind a settle time reads. */
  revisionsOfKind(runId: number, _kind: string): Promise<Revisions> {
    const revisions = this.revisions.get(runId);
    if (!revisions) this.asked.add(runId);
    return Promise.resolve(revisions ?? []);
  }
}
