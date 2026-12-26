import type { Logger } from '@nestjs/common';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import type { RunEntity } from '../../history/entities';
import type { RunRepository } from '../../history/runs/run.repository';
import { storedState } from '../../history/run-state';
import { blockedOnPerson, stepRuns, waitsOnLimit } from '../../contract/states/waits';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { actionsFor } from '../../contract/commands/run-actions';
import { isSubtask } from '../../contract/steps/subtask';
import type { RebaseEvent, SubtaskMergeRequest, TaskMove } from '../../steps/shared/subtasks/subtask-ops';
import type { DocumentRepository } from '../../history/documents/document.repository';
import { mergeHandoff } from '../../steps/shared/visits/handoff';
import type { RunRebase } from '../../steps/run-rebase';
import type { CommandService } from '../commands/command.service';
import { epicMovedNote } from '../../steps/implement/split/rebase';
import { queuePendingRebase } from '../lifecycle/pending-rebase';
import { refusedAsBusy } from '../../history/commands/run-busy';

/** The idempotency key every move of a part by its parent starts with. */
const MOVE_KEY = 'subtask-rebase-';

/**
 * The rebase commands of the subtask runs of a parent. One rule decides which open parts move for every path that
 * moves an epic's branch: a part that waits on a question or a sibling moves and keeps its wait, a part that waits
 * at any step on a wait that takes a Rebase moves with or without an event (and keeps its wait when it is a limit), a stopped part is left as it is, and any
 * other part moves as its state allows.
 */
export class SubtaskRebases {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly commands: CommandService,
    private readonly rebaser: RunRebase | undefined,
    private readonly asking: (run: RunEntity) => Promise<boolean>,
    private readonly mergeRequests: (run: RunEntity) => Promise<SubtaskMergeRequest[]>,
    private readonly parentTip: (run: RunEntity) => Promise<string | null>,
    private readonly logger: Logger,
  ) {}

  /** True when the run waits on a question or a sibling: a move puts it on the new tree and leaves it waiting. */
  async keepsWait(run: RunEntity): Promise<boolean> {
    const { state, reason } = storedState(run);
    return state === 'waiting' && (reason?.code === ERROR_CODES.SUBTASK_WAITING || (await this.asking(run)));
  }

  /**
   * The one read of a part's move. The move is the run's newest Rebase command, whoever sent it (its epic, a person
   * or a planner), by creation time, then stored order. It reads moving while that command is queued or running, in
   * any state of the run; failed with its error while the run is blocked or failed and the command is the run's newest
   * of any type; null otherwise: no Rebase, one that succeeded, or one a later command replaced.
   */
  async moveOf(run: RunEntity): Promise<TaskMove | null> {
    const commands = await this.commands.listForRun(run.id);
    const move = commands.filter((command) => command.type === 'rebase').pop();
    if (!move) return null;
    if (move.state === 'accepted' || move.state === 'executing') return { kind: 'moving' };
    const { state, reason } = storedState(run);
    if (move.state !== 'failed' || commands[commands.length - 1] !== move) return null;
    if (!blockedOnPerson(state, reason) && state !== 'failed') return null;
    const stored = JSON.parse(move.result ?? 'null') as { error?: { message?: string } } | null;
    return { kind: 'failed', reason: stored?.error?.message ?? 'the move failed' };
  }

  /** True when the run goes on after the move; false when it was not moved or was moved and keeps its wait. */
  async rebase(run: RunEntity, event?: RebaseEvent): Promise<boolean> {
    const take = await this.canTakeRebase(run, !!event);
    if (!take) return false;
    const { state, reason } = storedState(run);
    if (stepRuns(state, reason)) {
      if (event) await queuePendingRebase(this.documents, run, event.note);
      return !!event;
    }
    try {
      const tip = event?.tip ?? (await this.parentTip(run));
      if (!tip) {
        this.logger.warn(`${run.key} was not rebased: its parent has no tip to move it onto`);
        return false;
      }
      await this.sendRebase(run, tip, take.keepsWait, event?.note ?? epicMovedNote());
    } catch (error) {
      this.logger.warn(`${run.key} was not rebased: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    if (event) await this.noteRebase(run, event.note);
    return !take.keepsWait;
  }

  /**
   * Sends the Rebase. The key names the parent tip the run moves onto; when the command of that key died, the next
   * try is a new event named after the command that died, so a rebase that failed once is sent again and never the
   * same one twice.
   */
  private async sendRebase(run: RunEntity, tip: string, keepsWait: boolean, note: string): Promise<void> {
    const payload = keepsWait ? { byParent: true, note, keepsWait: true } : { byParent: true, note };
    let idempotencyKey = `${MOVE_KEY}${run.key}-${tip}`;
    for (;;) {
      const sent = await this.commands.accept('rebase', run.key, payload, { idempotencyKey });
      if (!sent.replayed || sent.command.state !== 'failed') return;
      idempotencyKey = `${idempotencyKey}-after-${sent.command.id}`;
    }
  }

  /**
   * Moves the run onto its parent's branch through its Rebase, by its parent. The run keeps its state for the rerun
   * that follows; a conflict stays parked for its implement agent. An error goes to the caller.
   */
  async catchUp(run: RunEntity): Promise<void> {
    try {
      await this.rebaser?.rebase(run.key, false, true, false, true);
    } catch (error) {
      // A step of the run is under way: its tree stays, and the move waits as its pending rebase.
      if (!refusedAsBusy(error)) throw error;
      await queuePendingRebase(this.documents, run, epicMovedNote());
    }
  }

  /**
   * How the run takes a rebase, or null when it does not: a stopped run is a person's, and a failed or working one
   * is moved only for an event. A run that keeps its wait, or waits on a wait that takes a Rebase, moves when it has
   * worktrees, a merge request or not.
   */
  private async canTakeRebase(run: RunEntity, byEvent: boolean): Promise<{ keepsWait: boolean } | null> {
    const { state, reason } = storedState(run);
    const states = byEvent ? ['failed', 'waiting', 'working'] : ['failed', 'waiting'];
    if (!states.includes(state)) return null;
    // A subtask moved by an event or kept in its wait has worktrees to move even before it made a merge request.
    const worktrees = !!(await this.documents.latestBody(run.key, ARTIFACTS.repos.kind));
    if (await this.keepsWait(run)) return worktrees ? { keepsWait: true } : null;
    if (state === 'waiting' && worktrees && actionsFor(state, reason?.code ?? null).includes('rebase')) {
      return { keepsWait: waitsOnLimit(state, reason) };
    }
    if ((await this.mergeRequests(run)).length > 0 || (byEvent && worktrees)) return { keepsWait: false };
    return null;
  }

  private async noteRebase(run: RunEntity, note: string): Promise<void> {
    const handoff = await this.documents.latestBody(run.key, ARTIFACTS.handoff.kind);
    await this.documents.putDocument(run, ARTIFACTS.handoff.kind, mergeHandoff(handoff, 'rebase', note));
  }

  /**
   * Takes the rebase a working subtask run was sent, now that its step has ended. Returns the step the run goes on
   * at, or null when nothing was waiting or the rebase was refused.
   */
  async applyPendingRebase(key: string): Promise<string | null> {
    const run = await this.runs.findRun(key);
    const note =
      run && isSubtask(run) ? (await this.documents.latestBody(key, ARTIFACTS.pendingRebase.kind))?.trim() : '';
    if (!run || !note) return null;
    await this.documents.putDocument(run, ARTIFACTS.pendingRebase.kind, '');
    try {
      await this.rebaser?.rebase(key, false, true);
    } catch (error) {
      this.logger.warn(`${key} was not rebased: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
    const moved = await this.runs.findRun(key);
    if (moved) await this.noteRebase(moved, note);
    return moved?.currentStep ?? null;
  }
}
