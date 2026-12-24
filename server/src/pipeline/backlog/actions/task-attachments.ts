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

/** A picture of a run, named `<run key>:<file>` by the planner: its run key and file, or null for an upload id. */
function pictureOf(id: string): { run: string; file: string } | null {
  const at = id.indexOf(':');
  return at > 0 ? { run: id.slice(0, at), file: id.slice(at + 1) } : null;
}

/** A picture id the planner named, with the run key and file it names. */
interface PictureId {
  id: string;
  run: string;
  file: string;
}

/** The name a task holds an id under: a picture of a run is held as `<run key>-<file>`, any other id as it is. */
function heldName(id: string): string {
  const picture = pictureOf(id);
  return picture ? `${picture.run}-${picture.file}` : id;
}

/** The files of a backlog task that has not started: they are kept under the task's file owner until its run takes them. */
@Injectable()
export class TaskAttachments {
  constructor(
    private readonly store: AttachmentStore,
    private readonly runs: RunRepository,
  ) {}

  /**
   * The list a task holds once the given ids are on it, in their order. A file the task holds stays as it is, a picture
   * of a run is copied under its held name, a file the chat of its backlog holds is copied, and any other id is claimed
   * from the uploads.
   */
  async claim(task: BacklogTaskRecord, ids: readonly string[]): Promise<AttachmentRef[]> {
    if (!Array.isArray(ids)) throw new BadRequestException('attachments is a list of upload ids');
    const held = new Map(task.attachments.map((ref) => [ref.id, ref]));
    // Two ids that name one file, a picture by its run key and by the name it is held under, are one file.
    const wanted = [...new Map(ids.filter((id) => typeof id === 'string').map((id) => [heldName(id), id])).values()];
    const fresh = wanted.filter((id) => !held.has(heldName(id)));
    // Every id is checked before the first write, so a refused id leaves no file behind.
    const pictures = await this.knownPictures(fresh);
    const uploads = fresh.filter((id) => pictureOf(id) === null);
    const claimed = await this.store.claim(ownerOf(task), uploads, backlogMessageKey(task.backlogId));
    const copies = await this.copyPictures(task, pictures);
    if (copies.size + claimed.length > 0) {
      // The files of a run's own key are part of its view; the write is no run write, so it says so itself.
      this.runs.notify(task.key);
    }
    const refs = new Map([...copies, ...claimed.map((ref) => [ref.id, ref] as const)]);
    return wanted.map((id) => held.get(heldName(id)) ?? (refs.get(id) as AttachmentRef));
  }

  /** The pictures among the ids, each with its run key and file; a run or file that is not there refuses the change. */
  private async knownPictures(ids: string[]): Promise<PictureId[]> {
    const pictures = ids.flatMap((id) => {
      const picture = pictureOf(id);
      return picture ? [{ id, ...picture }] : [];
    });
    for (const { id, run, file } of pictures) {
      if (!(await this.pictureKnown(run, file))) {
        throw new BadRequestException(`the file ${id} is not known. Send it again.`);
      }
    }
    return pictures;
  }

  /** Copies each picture into the task's folder under its held name, and returns the copies by the id that named them. */
  private async copyPictures(task: BacklogTaskRecord, pictures: PictureId[]): Promise<Map<string, AttachmentRef>> {
    const copies = new Map<string, AttachmentRef>();
    for (const { id, run, file } of pictures) {
      const name = heldName(id);
      const size = await this.store.copyAs(run, file, ownerOf(task), name);
      copies.set(id, { id: name, name, size });
    }
    return copies;
  }

  /** Whether the run exists and holds the file in its own attachments: a name the store lists, never a path. */
  private async pictureKnown(run: string, file: string): Promise<boolean> {
    return (await this.runs.findRun(run)) !== null && this.store.names(run).includes(file);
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
