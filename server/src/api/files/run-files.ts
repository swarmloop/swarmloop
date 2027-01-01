import { Injectable } from '@nestjs/common';
import { open, stat } from 'fs/promises';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import type { AttachmentRef } from '../../contract/documents/attachments';
import { fileRoute, type RunFilesView, type RunImageView } from '../../contract/documents/run-files';
import { AttachmentStore } from '../../history/files/attachment-store';
import { listRunCheckFiles, reportsOf } from '../../history/files/run-check-files';
import { listRunImages } from '../../history/files/run-image-list';
import { attachmentsDir } from '../../history/files/run-paths';
import { RunRepository } from '../../history/runs/run.repository';
import { requireListedRun } from '../run-queries/run';
import { fileKind } from './content-types';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The files of an owner with the route of each, for a view of a chat message or a task.
 * A file that already has a route (a picture under /files/) keeps it; any other file gets the attachments route.
 */
export function withFilePaths(owner: string, refs: readonly AttachmentRef[]): AttachmentRef[] {
  return refs.map((ref) => ({
    ...ref,
    path: ref.path?.startsWith('/files/') ? ref.path : fileRoute(owner, 'attachments', ref.name),
  }));
}

/** The width and height in a PNG's header; 0 and 0 for a file that is not a PNG, or too short to say. */
async function pngSize(path: string): Promise<{ width: number; height: number }> {
  const file = await open(path, 'r');
  try {
    const head = Buffer.alloc(24);
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    if (bytesRead < head.length || !head.subarray(0, 8).equals(PNG_SIGNATURE)) {
      return { width: 0, height: 0 };
    }
    return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
  } finally {
    await file.close();
  }
}

/** Every file a person can open from a run: its pictures and its attachments. */
@Injectable()
export class RunFiles {
  constructor(
    private readonly config: AppConfig,
    private readonly runs: RunRepository,
    private readonly attachments: AttachmentStore,
  ) {}

  /** The files of a run that is known to exist: a page that has read the run asks for them without reading it again. */
  async filesOf(key: string): Promise<RunFilesView> {
    const refs = await this.attachmentRefs(key);
    const attached = withFilePaths(key, refs);
    const attachedPictures = await Promise.all(
      attached
        .filter((ref) => fileKind(ref.name).type.startsWith('image/'))
        .map((ref) => this.attachedPicture(key, ref)),
    );
    const checkFiles = await listRunCheckFiles(this.config, key);
    return {
      images: [...(await listRunImages(this.config, key)), ...attachedPictures],
      attachments: attached,
      checkFiles,
      reports: reportsOf(key, checkFiles),
    };
  }

  /** The files of the run `key`, or a refusal when the run is not listed. */
  async view(key: string): Promise<RunFilesView> {
    await requireListedRun(this.runs, key);
    return this.filesOf(key);
  }

  private async attachmentRefs(key: string): Promise<AttachmentRef[]> {
    const dir = attachmentsDir(this.config, key);
    const refs: AttachmentRef[] = [];
    for (const name of this.attachments.names(key)) {
      const info = await stat(join(dir, name)).catch(() => null);
      if (info?.isFile()) refs.push({ id: name, name, size: info.size });
    }
    return refs;
  }

  /** An image attachment is a reference the person gave the run, from its start. It names no scheme, so it reads as light. */
  private async attachedPicture(key: string, ref: AttachmentRef): Promise<RunImageView> {
    const size = await pngSize(join(attachmentsDir(this.config, key), ref.name)).catch(() => ({ width: 0, height: 0 }));
    return {
      step: 'start',
      round: '0',
      kind: 'reference',
      screen: ref.name,
      ...size,
      scheme: 'light',
      path: ref.path as string,
    };
  }
}
