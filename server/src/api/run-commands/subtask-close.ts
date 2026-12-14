import { Injectable, Logger } from '@nestjs/common';
import { hasStarted, parseSubtasks, SUBTASKS_KIND } from '../../contract/steps/subtask';
import type { RunEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { SubtaskPort } from '../../pipeline/subtasks/port';
import { closeRequests } from '../../steps/shared/subtasks/subtask-requests-close';

/** Closes the open merge requests of the subtasks of a parent. */
@Injectable()
export class SubtaskClose {
  private readonly logger = new Logger(SubtaskClose.name);

  constructor(
    private readonly runs: RunRepository,
    private readonly subtasks: SubtaskPort,
    private readonly hosts: CodeHostRegistry,
    private readonly documents: DocumentRepository,
  ) {}

  /** Closes the open merge requests of every subtask, then removes their runs and worktrees. */
  async removeAll(parent: RunEntity): Promise<void> {
    await this.remove(parent, new Set());
  }

  /**
   * Like `removeAll`, except the parts of the tasks that have started stay as they are, with their runs, work and
   * merge requests: the plan keeps those tasks, so a replay must too.
   */
  async removeNotStarted(parent: RunEntity): Promise<void> {
    const stored = parseSubtasks(await this.documents.latestBody(parent.key, SUBTASKS_KIND));
    await this.remove(parent, new Set(stored.filter(hasStarted).map((task) => task.id)));
  }

  private async remove(parent: RunEntity, keep: ReadonlySet<string>): Promise<void> {
    await this.closeAll(parent, keep);
    await this.subtasks.removeAll(parent, keep);
  }

  /** A close that fails is logged: the replay or removal goes on. A merged request stays as it is. */
  private async closeAll(parent: RunEntity, keep: ReadonlySet<string>): Promise<void> {
    for (const child of await this.runs.childRuns(parent)) {
      if (child.taskId && keep.has(child.taskId)) continue;
      await closeRequests(this.hosts, parent, child, () => this.subtasks.mergeRequests(child), this.logger);
    }
  }
}
