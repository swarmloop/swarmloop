import { Injectable, Logger } from '@nestjs/common';
import { hasStarted, parseSubtasks, SUBTASKS_KIND } from '../../contract/steps/subtask';
import type { RunEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { PipelineService } from '../../pipeline/pipeline.service';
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
    private readonly pipeline: PipelineService,
  ) {}

  /**
   * Closes the open merge requests of every subtask, then removes their runs and worktrees. Returns false, and removes
   * nothing, when a Stop overtook a subtask or `stopped` reads true once the closes have ended.
   */
  async removeAll(parent: RunEntity, stopped: () => boolean): Promise<boolean> {
    return this.remove(parent, new Set(), stopped);
  }

  /**
   * Like `removeAll`, except the parts of the tasks that have started stay as they are, with their runs, work and
   * merge requests: the plan keeps those tasks, so a replay must too.
   */
  async removeNotStarted(parent: RunEntity, stopped: () => boolean): Promise<boolean> {
    const stored = parseSubtasks(await this.documents.latestBody(parent.key, SUBTASKS_KIND));
    return this.remove(parent, new Set(stored.filter(hasStarted).map((task) => task.id)), stopped);
  }

  private async remove(parent: RunEntity, keep: ReadonlySet<string>, stopped: () => boolean): Promise<boolean> {
    const overtaken = await this.closeAll(parent, keep);
    if (overtaken || stopped()) return false;
    await this.subtasks.removeAll(parent, keep);
    return true;
  }

  /**
   * Every subtask is interrupted at once, and each one's merge requests close once its own step has left. Every close
   * ends before this returns, even when one fails; a failure is rethrown after all of them have ended.
   */
  private async closeAll(parent: RunEntity, keep: ReadonlySet<string>): Promise<boolean> {
    const open = (await this.runs.childRuns(parent)).filter((child) => !child.taskId || !keep.has(child.taskId));
    const results = await Promise.allSettled(open.map((child) => this.closeOnceLeft(parent, child)));
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failed) throw failed.reason;
    return results.some((result) => result.status === 'fulfilled' && result.value);
  }

  /**
   * Closes a subtask's open merge requests once its step has left. The run is held while they close, so its step cannot
   * open one again. Resolves true when a Stop overtook the subtask: its interrupt answered stopped, or its hold reads
   * stopped before the requests close or before the hold is released. An overtaken subtask's requests are not closed
   * here, and its run is left to the removal, which is then refused. A close that fails is logged: the replay or removal
   * goes on, and a merged request stays as it is.
   */
  private async closeOnceLeft(parent: RunEntity, child: RunEntity): Promise<boolean> {
    const interrupted = await this.pipeline.interrupt(child.key, { command: 'remove' });
    if (interrupted.kind === 'stopped') return true;
    const { hold } = interrupted;
    try {
      if (hold.stopped()) return true;
      await closeRequests(this.hosts, parent, child, () => this.subtasks.mergeRequests(child), this.logger);
      return hold.stopped();
    } finally {
      hold.release();
    }
  }
}
