import { Logger } from '@nestjs/common';
import { parseSubtasks, SUBTASKS_KIND } from '../../contract/steps/subtask';
import { SKIPPED_NOTE } from '../../contract/states/run-state';
import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import { storedState } from '../../history/run-state';
import { waitsOnMerge } from '../../contract/states/waits';
import { EPIC_CLOSED_NOTE, skippedByEpic } from '../../steps/shared/subtasks/subtask-skip-reason';
import type { SubtaskOps } from '../../steps/shared/subtasks/subtask-ops';
import { backgroundWork } from '../../core/runtime/background-work';
import { ServerClosing } from '../../core/errors/server-closing';

/**
 * Closes every subtask of an epic that merged, closed or was skipped which is not done: a waiting or failed run, a run
 * its epic marked skipped, or a skipped run whose workspace is still there. A subtask that ended keeps its outcome, and a
 * closed and freed one is left alone, so a second pass changes nothing. A subtask a step holds is closed in the background,
 * once per key, so the pass never waits for a running step; a server close waits for those closes.
 */
export class EpicLeftovers {
  private readonly logger = new Logger(EpicLeftovers.name);
  private readonly owner = backgroundWork.owner('EpicLeftovers');
  /** The background close in flight for each subtask key: one per key, gone when it ends. */
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly subtasks: SubtaskOps,
    private readonly claimed: (key: string) => boolean,
  ) {}

  /** Waits for the background closes in flight; no new close starts after it. */
  close(): Promise<void> {
    return this.owner.close();
  }

  async run(): Promise<void> {
    const ended = (await this.runs.listDoneEpicsWithOpenSubtasks()).filter((epic) => {
      const { outcome } = storedState(epic);
      return outcome === 'merged' || outcome === 'closed' || outcome === 'skipped';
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
        if (this.leftAlone(child, epicOutcome, task?.status)) continue;
        await this.closeChild(
          epic,
          child,
          this.reasonOf(epicOutcome, task?.status === 'skipped' ? task.note : undefined),
        );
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

  private leftAlone(child: RunEntity, epicOutcome: string | null, taskStatus: string | undefined): boolean {
    const { state, reason, outcome } = storedState(child);
    if (outcome === 'merged' || outcome === 'closed') return true;
    if (waitsOnMerge(state, reason)) return epicOutcome !== 'skipped' && taskStatus !== 'skipped';
    return outcome === 'skipped' && child.workspace === 'removed';
  }

  private reasonOf(epicOutcome: string | null, note: string | undefined): string {
    if (epicOutcome === 'closed') return EPIC_CLOSED_NOTE;
    if (epicOutcome === 'skipped') return SKIPPED_NOTE;
    return skippedByEpic(note);
  }

  /** Closes the child now, or in the background when a step holds it or runs it: the pass does not wait for that step. */
  private closeChild(epic: RunEntity, child: RunEntity, reason: string): Promise<void> {
    if (this.inFlight.has(child.key)) return Promise.resolve();
    if (this.claimed(child.key) || child.status === 'running') {
      this.inFlight.set(
        child.key,
        this.owner.track(this.closeInBackground(epic, child, reason)).finally(() => this.inFlight.delete(child.key)),
      );
      return Promise.resolve();
    }
    return this.subtasks.closeSkipped(epic, child, reason);
  }

  /** The background close: a server close ends it quietly, and any other failure is logged. */
  private async closeInBackground(epic: RunEntity, child: RunEntity, reason: string): Promise<void> {
    try {
      await this.subtasks.closeSkipped(epic, child, reason);
    } catch (error) {
      if (error instanceof ServerClosing) return;
      this.logger.warn(
        `closing ${child.key} of ${epic.key} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
