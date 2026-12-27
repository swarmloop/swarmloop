import { Injectable, Logger } from '@nestjs/common';
import { hasStarted, parseSubtasks, SUBTASKS_KIND } from '../../contract/steps/subtask';
import type { RunEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { SubtaskPort } from '../../pipeline/subtasks/port';
import { closeListed, closeRequests } from '../../steps/shared/subtasks/subtask-requests-close';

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

  /**
   * Closes the open merge requests of every subtask, then removes their runs and worktrees. A `strict` close throws
   * when a request does not close, before anything is removed, so the removal can be tried again.
   */
  async removeAll(parent: RunEntity, strict = false): Promise<void> {
    await this.remove(parent, new Set(), strict);
  }

  /** Closes the open merge requests of a run itself; a close that fails throws, so its removal is kept. */
  closeOwn(run: RunEntity): Promise<void> {
    return closeListed(this.hosts, run, () => this.subtasks.mergeRequests(run));
  }

  /**
   * Like `removeAll`, except the parts of the tasks that have started stay as they are, with their runs, work and
   * merge requests: the plan keeps those tasks, so a replay must too.
   */
  async removeNotStarted(parent: RunEntity): Promise<void> {
    const stored = parseSubtasks(await this.documents.latestBody(parent.key, SUBTASKS_KIND));
    await this.remove(parent, new Set(stored.filter(hasStarted).map((task) => task.id)), false);
  }

  private async remove(parent: RunEntity, keep: ReadonlySet<string>, strict: boolean): Promise<void> {
    await this.closeAll(parent, keep, strict);
    await this.subtasks.removeAll(parent, keep);
  }

  /**
   * A close that fails is logged, and the replay or removal goes on, unless `strict`: then it throws. A merged request
   * stays as it is.
   */
  private async closeAll(parent: RunEntity, keep: ReadonlySet<string>, strict: boolean): Promise<void> {
    for (const child of await this.runs.childRuns(parent)) {
      if (child.taskId && keep.has(child.taskId)) continue;
      if (strict) {
        await closeListed(this.hosts, parent, () => this.subtasks.mergeRequests(child));
      } else {
        await closeRequests(this.hosts, parent, child, () => this.subtasks.mergeRequests(child), this.logger);
      }
    }
  }
}
