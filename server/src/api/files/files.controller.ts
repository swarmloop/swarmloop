import { Controller, Get, Header, NotFoundException, Param, StreamableFile } from '@nestjs/common';
import { createReadStream } from 'fs';
import { realpath, stat } from 'fs/promises';
import { resolve, sep } from 'path';
import Joi from 'joi';
import { AppConfig } from '../../config/env/env';
import type { RunFilesView } from '../../contract/documents/run-files';
import { input } from '../../core/input/pipe';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { attachmentsDir, imagesDir } from '../../history/files/run-paths';
import { fileKind } from './content-types';
import { RunFiles } from './run-files';

const word = Joi.string().min(1);
/** The file name under `*name`: one segment, or the segments of a nested path. */
export const fileName = Joi.alternatives(word, Joi.array().items(word));

/** The file at `name` inside `folder`, or null when it is outside, missing or not a file. */
async function fileInside(folder: string, name: string): Promise<string | null> {
  try {
    const base = await realpath(folder);
    const target = resolve(base, name);
    // The name is judged before the file system is touched, then again after links are followed.
    if (!target.startsWith(`${base}${sep}`)) return null;
    const file = await realpath(target);
    return file.startsWith(`${base}${sep}`) && (await stat(file)).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** Serves the pictures and attachments of runs and chats to whoever is signed in. */
@Controller()
export class FilesController {
  constructor(
    private readonly config: AppConfig,
    private readonly runFiles: RunFiles,
  ) {}

  /** Every file a person can open from a run: its pictures and its attachments. */
  @Get('runs/:key/files')
  list(@Param('key', input(word)) key: string): Promise<RunFilesView> {
    return this.runFiles.view(key);
  }

  /** One file of an owner's attachments or images folder, streamed. Anything outside that folder is not found. */
  @Get('files/:owner/:folder/*name')
  @Header('X-Content-Type-Options', 'nosniff')
  async serve(
    @Param('owner', input(word)) owner: string,
    @Param('folder', input(word)) folder: string,
    @Param('name', input(fileName)) name: string | string[],
  ): Promise<StreamableFile> {
    const file = await fileInside(this.folderOf(owner, folder), Array.isArray(name) ? name.join('/') : name);
    if (file === null) {
      throw new NotFoundException('file is missing');
    }
    const { type, inline } = fileKind(file);
    return new StreamableFile(createReadStream(file), {
      type,
      disposition: inline ? 'inline' : 'attachment',
    });
  }

  private folderOf(owner: string, folder: string): string {
    try {
      if (folder === 'attachments') return attachmentsDir(this.config, owner);
      if (folder === 'images') return imagesDir(this.config, owner);
    } catch (error) {
      if (!(error instanceof SwarmloopError)) throw error;
    }
    throw new NotFoundException('file is missing');
  }
}
