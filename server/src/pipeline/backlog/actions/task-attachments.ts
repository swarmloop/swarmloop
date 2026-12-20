import { BadRequestException, Injectable } from '@nestjs/common';
import type { AttachmentRef } from '../../../contract/documents/attachments';
import { backlogMessageKey } from '../../../history/backlog/message-key';
import type { BacklogTaskRecord } from '../../../history/backlog/writers';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { RunRepository } from '../../../history/runs/run.repository';

/** The key that holds a task's files: its file owner, else its own key. */
function ownerOf(task: Pick<BacklogTaskRecord, 'attachmentsOwner' | 'key'>): string {
  return task.attachmentsOwner ?? task.key;
}

/** The files of a backlog task that has not started: they are kept under the task's file owner until its run takes them. */
@Injectable()
export class TaskAttachments {
  constructor(
    private readonly store: AttachmentStore,
    private readonly runs: RunRepository,
  ) {}

  /**
   * The list a task holds once the given ids are on it, in their order. A file the task holds stays as it is, a file
   * the chat of its backlog holds is copied, and any other id is claimed from the uploads.
   */
  async claim(task: BacklogTaskRecord, ids: readonly string[]): Promise<AttachmentRef[]> {
    if (!Array.isArray(ids)) throw new BadRequestException('attachments is a list of upload ids');
    const held = new Map(task.attachments.map((ref) => [ref.id, ref]));
    const wanted = [...new Set(ids.filter((id) => typeof id === 'string'))];
    const fresh = wanted.filter((id) => !held.has(id));
    const claimed = await this.store.claim(ownerOf(task), fresh, backlogMessageKey(task.backlogId));
    if (claimed.length > 0) {
      // The files of a run's own key are part of its view; the write is no run write, so it says so itself.
      this.runs.notify(task.key);
    }
    const refs = new Map([...held, ...claimed.map((ref) => [ref.id, ref] as const)]);
    return wanted.map((id) => refs.get(id) as AttachmentRef);
  }

  /** Removes the files of the task's refs that the new list no longer holds. */
  async dropRemoved(task: BacklogTaskRecord, kept: readonly AttachmentRef[]): Promise<void> {
    const keptIds = new Set(kept.map(({ id }) => id));
    await this.removeFiles(
      task,
      task.attachments.filter(({ id }) => !keptIds.has(id)),
    );
  }

  /** Removes every file in a task's folder, claimed files that no ref names included. */
  removeAll(task: BacklogTaskRecord): Promise<void> {
    const owner = ownerOf(task);
    return this.store.drop(owner, this.store.names(owner));
  }

  private removeFiles(task: BacklogTaskRecord, refs: readonly AttachmentRef[]): Promise<void> {
    return this.store.drop(
      ownerOf(task),
      refs.map(({ name }) => name),
    );
  }
}
