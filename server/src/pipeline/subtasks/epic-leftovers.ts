import { parseSubtasks, SUBTASKS_KIND } from '../../contract/steps/subtask';
import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import { storedState } from '../../history/run-state';
import { waitsOnMerge } from '../../contract/states/waits';
import { EPIC_CLOSED_NOTE, skippedByEpic } from '../../steps/shared/subtasks/subtask-skip-reason';
import type { SubtaskOps } from '../../steps/shared/subtasks/subtask-ops';

/**
 * Closes every subtask of an epic that merged or closed which is not done: a waiting or failed run, a run its epic
 * marked skipped, or a skipped run whose workspace is still there. A subtask that ended keeps its outcome, and a closed
 * and freed one is left alone, so a second pass changes nothing.
 */
export class EpicLeftovers {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly subtasks: SubtaskOps,
  ) {}

  async run(): Promise<void> {
    const ended = (await this.runs.listDoneEpicsWithOpenSubtasks()).filter((epic) => {
      const { outcome } = storedState(epic);
      return outcome === 'merged' || outcome === 'closed';
    });
    const found = await this.childrenOf(ended);
    const taskLists = await this.documents.latestBodyOfRuns(
      found.map(({ epic }) => epic.key),
      SUBTASKS_KIND,
    );
    for (const { epic, children } of found) {
      const epicOutcome = storedState(epic).outcome;
      const tasks = parseSubtasks(taskLists.get(epic.key) ?? null);
      for (const child of children) {
        const task = tasks.find((item) => item.id === child.taskId);
        if (this.leftAlone(child, task?.status)) continue;
        const reason =
          epicOutcome === 'closed'
            ? EPIC_CLOSED_NOTE
            : skippedByEpic(task?.status === 'skipped' ? task.note : undefined);
        await this.subtasks.closeSkipped(epic, child, reason);
      }
    }
  }

  /** The epics that have subtask rows, each with its children in the order of its task lines: two reads for all of them. */
  private async childrenOf(epics: readonly RunEntity[]): Promise<{ epic: RunEntity; children: RunEntity[] }[]> {
    const lines = await this.runs.children(epics.map((epic) => epic.id));
    const rows = new Map(
      (await this.runs.listByKeys([...lines.values()].flatMap((line) => line.map(({ key }) => key)))).map((row) => [
        row.key,
        row,
      ]),
    );
    return epics
      .map((epic) => ({ epic, children: (lines.get(epic.id) ?? []).flatMap((line) => rows.get(line.key) ?? []) }))
      .filter(({ children }) => children.length > 0);
  }

  private leftAlone(child: RunEntity, taskStatus: string | undefined): boolean {
    const { state, reason, outcome } = storedState(child);
    if (outcome === 'merged' || outcome === 'closed') return true;
    if (waitsOnMerge(state, reason)) return taskStatus !== 'skipped';
    return outcome === 'skipped' && child.workspace === 'removed';
  }
}
