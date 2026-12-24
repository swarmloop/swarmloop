import { BadRequestException, Injectable } from '@nestjs/common';
import { basename } from 'path';
import type { AttachmentRef } from '../../../contract/documents/attachments';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { backlogMessageKey } from '../../../history/backlog/message-key';
import type { BacklogTaskRecord } from '../../../history/backlog/writers';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { RunRepository } from '../../../history/runs/run.repository';
import { isTaskRunOrBelow, taskRunKeys } from '../task-runs';

/** The key that holds a task's files: its file owner, else its own key. */
function ownerOf(task: Pick<BacklogTaskRecord, 'attachmentsOwner' | 'key'>): string {
  return task.attachmentsOwner ?? task.key;
}

/** A file of a run's own attachments: an id `<run key>:<file>`, split at its first colon. */
interface Picture {
  runKey: string;
  file: string;
}

/**
 * The picture an id names, or null for any other id (an upload id or a file of the chat). The file of a picture is one
 * name of the run's folder: an id with a path in it is no picture, so it is refused as an unknown file.
 */
function pictureOf(id: string): Picture | null {
  const at = id.indexOf(':');
  if (at <= 0) return null;
  const file = id.slice(at + 1);
  const plain = file !== '' && file !== '.' && file !== '..' && basename(file) === file;
  return plain ? { runKey: id.slice(0, at), file } : null;
}

/** The id a picture holds on its task: `<run key>-<file>`, which is also the name its copy keeps. */
function pictureRef({ runKey, file }: Picture): string {
  return `${runKey}-${file}`;
}

/** The id a given id holds on the task: a picture holds its own `<run key>-<file>`, any other id holds itself. */
function refIdOf(id: string): string {
  const picture = pictureOf(id);
  return picture ? pictureRef(picture) : id;
}

/** The files of a backlog task that has not started: they are kept under the task's file owner until its run takes them. */
@Injectable()
export class TaskAttachments {
  constructor(
    private readonly store: AttachmentStore,
    private readonly runs: RunRepository,
    private readonly backlogs: BacklogRepository,
  ) {}

  /**
   * The list a task holds once the given ids are on it, in their order. A file the task holds stays as it is, a picture
   * of a run is copied from that run's attachments, a file the chat of its backlog holds is copied, and any other id is
   * claimed from the uploads.
   */
  async claim(task: BacklogTaskRecord, ids: readonly string[]): Promise<AttachmentRef[]> {
    if (!Array.isArray(ids)) throw new BadRequestException('attachments is a list of upload ids');
    const held = new Map(task.attachments.map((ref) => [ref.id, ref]));
    // One id per ref: `<run key>:<file>` and `<run key>-<file>` name the same file on the task, so it is listed once.
    const byRef = new Map<string, string>();
    for (const id of ids) if (typeof id === 'string' && !byRef.has(refIdOf(id))) byRef.set(refIdOf(id), id);
    const wanted = [...byRef.values()];
    const fresh = wanted.filter((id) => !held.has(refIdOf(id)));
    const copied = await this.copyPictures(task, fresh);
    const claimed = await this.claimUploads(task, fresh, copied);
    if (copied.size > 0 || claimed.length > 0) {
      // The files of a run's own key are part of its view; the write is no run write, so it says so itself.
      this.runs.notify(task.key);
    }
    const refs = new Map<string, AttachmentRef>([...held, ...copied, ...claimed.map((ref) => [ref.id, ref] as const)]);
    return wanted.map((id) => refs.get(refIdOf(id)) as AttachmentRef);
  }

  /**
   * Copies the pictures among the ids into the task's folder, each under its `<run key>-<file>` name. A file that is not
   * there, or whose run is not one of this backlog's, refuses the claim, and the copies this claim made before it are
   * dropped again, so a refused claim leaves nothing. The backlog's task runs are read once for all the pictures.
   */
  private async copyPictures(task: BacklogTaskRecord, ids: readonly string[]): Promise<Map<string, AttachmentRef>> {
    const pictured = ids.flatMap((id) => {
      const picture = pictureOf(id);
      return picture ? [{ id, picture }] : [];
    });
    const copied = new Map<string, AttachmentRef>();
    if (pictured.length === 0) return copied;
    const owner = ownerOf(task);
    const taskRuns = taskRunKeys(await this.backlogs.tasks(task.backlogId));
    for (const { id, picture } of pictured) {
      const name = pictureRef(picture);
      const size = (await isTaskRunOrBelow(this.runs, picture.runKey, taskRuns))
        ? await this.store.copyAs(picture.runKey, owner, picture.file, name)
        : null;
      if (size === null) {
        await this.store.drop(owner, [...copied.keys()]);
        throw new BadRequestException(`the file ${id} is not known. Send it again.`);
      }
      copied.set(name, { id: name, name, size });
    }
    return copied;
  }

  /**
   * Claims the upload ids from the uploads into the task's folder. A refused claim drops the picture copies this claim
   * made, so a refused list leaves no copy.
   */
  private async claimUploads(
    task: BacklogTaskRecord,
    ids: readonly string[],
    copied: ReadonlyMap<string, AttachmentRef>,
  ): Promise<AttachmentRef[]> {
    const owner = ownerOf(task);
    try {
      return await this.store.claim(
        owner,
        ids.filter((id) => pictureOf(id) === null),
        backlogMessageKey(task.backlogId),
      );
    } catch (error) {
      await this.store.drop(owner, [...copied.keys()]);
      throw error;
    }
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
