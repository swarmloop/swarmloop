import type { Logger } from '@nestjs/common';
import type { RunEntity } from '../../history/entities';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { RunRepository } from '../../history/runs/run.repository';
import type { RunRetention } from '../housekeeping/run-retention';
import { skipRun, type SkipControls } from '../commands/skip-run';
import type { Interrupted } from '../lifecycle/interrupt/running';
import { ServerClosing } from '../../core/errors/server-closing';
import { haltSignal, outsideHaltScope, untilScopeHalted } from '../../core/runtime/halt-scope';

export type { SkipControls };

/** What the close of a subtask run needs from its port. */
interface SubtaskEndPort {
  skipping(): SkipControls;
  closeMergeRequests(parent: RunEntity, run: RunEntity): Promise<void>;
}

/**
 * Ends the run of a subtask its epic skipped or ended: it is interrupted, its open questions are closed with the reason,
 * it reads `skipped` with the reason in words, its open merge requests are closed, and its workspace goes through
 * retention's one removal. A Stop that overtakes the skip leaves the run as it is, and the next pass over the ended epic
 * tries again. The interrupt ends when the epic's own step is halted, and a hold that arrives later is released. A
 * failure is logged and the next pass over the ended epic tries again; a server close and a halted step are rethrown.
 */
export class SubtaskEnd {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly chat: PlanChatStore,
    private readonly port: SubtaskEndPort,
    private readonly logger: Logger,
    private readonly retention?: RunRetention,
  ) {}

  async close(parent: RunEntity, child: RunEntity, reason: string): Promise<void> {
    try {
      const controls = this.port.skipping();
      const skipped = await skipRun(
        { runs: this.runs, documents: this.documents, chat: this.chat },
        { interrupt: (key) => this.interruptWaiting(controls, key), supersede: (runId) => controls.supersede(runId) },
        child,
        reason,
      );
      if (skipped === 'stopped') {
        this.logger.warn(`closing ${child.key} stopped: a Stop overtook it; the next pass tries again`);
        return;
      }
      if (skipped) await this.port.closeMergeRequests(parent, skipped);
      const run = skipped ?? child;
      if (run.workspace !== 'removed') await this.retention?.free(run);
    } catch (error) {
      if (error instanceof ServerClosing || haltSignal()?.aborted) throw error;
      this.logger.warn(`closing ${child.key} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Interrupts a part's run for the skip. The wait ends when this epic's step is halted, and the interrupt then goes on
   * alone: if it takes the hold later, the hold is released at once, so no run stays held by a skip nobody waits for.
   */
  private async interruptWaiting(controls: SkipControls, key: string): Promise<Interrupted> {
    haltSignal()?.throwIfAborted();
    const pending = outsideHaltScope(() => controls.interrupt(key));
    try {
      return await untilScopeHalted(pending);
    } catch (error) {
      void pending.then(
        (interrupted) => interrupted.kind === 'left' && interrupted.hold.release(),
        () => undefined,
      );
      throw error;
    }
  }
}
