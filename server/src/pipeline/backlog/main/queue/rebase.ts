import { Injectable } from '@nestjs/common';
import { noteChanged } from '../../../../core/runtime/operation';
import type { BacklogTaskRecord } from '../../../../history/backlog/backlog.repository';
import type { RunEntity } from '../../../../history/entities';
import { RepositoryHost } from '../../../../steps/shared/git-work/repository-host';
import type { LandingQueue } from '../../../../steps/shared/publishing/merge-landing';
import { CommandService } from '../../../commands/command.service';
import { BacklogEvents } from '../../events';
import type { MainReading } from '../../scheduling/task-readiness';
import type { Backlog } from './task-branch';

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What a rebase of the run answers to the landing: whether something was sent, and the note that says what. */
interface Sent {
  sent: boolean;
  note: string;
}

/** What the host reads of one request: its repository, the run's branch, its head and how it is out of line with main. */
interface Seen {
  repository: string;
  branch: string;
  head: string;
  word: string;
}

/** Moves a task's run onto main's tip, or hands its conflict to the run's implement agent. */
@Injectable()
export class BacklogRebase {
  constructor(
    private readonly host: RepositoryHost,
    private readonly commands: CommandService,
    private readonly events: BacklogEvents,
  ) {}

  /**
   * Moves the run onto main's tip, once per main head. When that move already ran and the host still reads the request
   * as behind or conflicting, its implement agent gets the conflict; so does a request the host refuses to merge as a
   * conflict. Sent says whether something went to the run; the note says what was sent or what is waited for.
   */
  async rebase(
    backlog: Backlog,
    task: BacklogTaskRecord,
    run: RunEntity,
    request: Parameters<LandingQueue['rebase']>[0],
    head: string,
    mains: Map<string, MainReading>,
  ): Promise<Sent> {
    const seen = { repository: request.repo, branch: request.branch, head };
    const { mergeability } = await this.host.gate(run, request, request.branch);
    // A request the host reads as clean was refused by its merge: a conflict, which a move onto main has not cleared.
    if (mergeability === 'clean') return this.handConflict(backlog, task, run, { ...seen, word: 'conflicting' });
    const reading = mains.get(request.repo);
    const main = reading && 'head' in reading ? reading.head : undefined;
    if (!main) return { sent: false, note: `waits for the head of ${request.branch}` };
    const key = `backlog-rebase-${task.slug}-${main}`;
    const moved = await this.send(backlog, task, run, { key, payload: {}, head, repository: request.repo });
    if ('refused' in moved) return { sent: false, note: moved.refused };
    if (!moved.replayed) return { sent: true, note: `rebased onto ${request.branch}; waits for its new head` };
    return this.handConflict(backlog, task, run, { ...seen, word: mergeability });
  }

  /** Hands the conflict the host reports to the run's implement agent, once per request head. */
  private async handConflict(backlog: Backlog, task: BacklogTaskRecord, run: RunEntity, seen: Seen): Promise<Sent> {
    const hostConflict = `${seen.repository} merge request is ${seen.word} with ${seen.branch}`;
    const key = `backlog-host-conflict-${task.slug}-${seen.head}`;
    const handed = await this.send(backlog, task, run, {
      key,
      payload: { hostConflict },
      head: seen.head,
      repository: seen.repository,
    });
    if ('refused' in handed) return { sent: false, note: handed.refused };
    return handed.replayed
      ? { sent: false, note: 'waits for its implement agent to resolve the conflict' }
      : { sent: true, note: 'handed its conflict to its implement agent' };
  }

  /** Sends one rebase of the run: whether it was a repeat, or the note of its refusal, which is tried again on the next tick. */
  private async send(
    backlog: Backlog,
    task: BacklogTaskRecord,
    run: RunEntity,
    rebase: { key: string; payload: Record<string, unknown>; head: string; repository: string },
  ): Promise<{ replayed: boolean } | { refused: string }> {
    try {
      const { replayed } = await this.commands.accept('rebase', run.key, rebase.payload, {
        idempotencyKey: rebase.key,
      });
      // Only a command that is new changes the repository: a replay sends nothing.
      if (!replayed) noteChanged(rebase.repository);
      return { replayed };
    } catch (error) {
      await this.events.rebaseRefused(backlog.id as number, {
        task: task.slug,
        head: rebase.head,
        message: reasonOf(error),
      });
      return { refused: `rebase refused: ${reasonOf(error)}` };
    }
  }
}
