import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Req,
  Res,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import { createReadStream } from 'fs';
import { Readable } from 'stream';
import { readFile, realpath, stat } from 'fs/promises';
import { join, resolve, sep } from 'path';
import Joi from 'joi';
import { ChecksOwnCredentials } from '../../auth/guard/public.decorator';
import type { ActorRequest } from '../../auth/guard/auth.guard';
import { AuthService } from '../../auth/sessions/auth.service';
import { REPORT_COOKIE, setReportPassCookie, type CookieResponse } from '../../auth/sessions/cookies';
import { cookieValue } from '../../auth/sessions/session.service';
import { AppConfig } from '../../config/env/env';
import { REPORT_POLICY, type RunFilesView } from '../../contract/documents/run-files';
import { input } from '../../core/input/pipe';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { checkFolderFiles, REPORT_PAGE } from '../../history/files/run-check-files';
import { attachmentsDir, imagesDir } from '../../history/files/run-paths';
import { fileKind } from './content-types';
import { ReportPasses } from './report-passes';
import { RunFiles } from './run-files';
import { zipOf } from './zip-archive';

const word = Joi.string().min(1);
const number = Joi.string().pattern(/^\d+$/);
/** A repository folder name: one segment that cannot step out of its folder. */
const repoName = word.invalid('.', '..');
/** A file of a kept check folder: the folder, then the path inside it. */
const CHECK_FOLDER_FILE = /^(check-files\/\d+\/[^/]+\/\d+)\/(.+)$/;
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
    private readonly auth: AuthService,
    private readonly passes: ReportPasses,
  ) {}

  /** Every file a person can open from a run: its pictures and its attachments. */
  @Get('runs/:key/files')
  list(@Param('key', input(word)) key: string): Promise<RunFilesView> {
    return this.runFiles.view(key);
  }

  /**
   * One file of an owner's attachments or images folder, streamed, with a policy that sandboxes it. It is open to a person who is
   * signed in, and to the files of a report folder that person opened: the report's frame has an origin of its own, so its own files come with
   * the pass that the report's `index.html` gave and no session. Anything outside that folder is not found.
   */
  @ChecksOwnCredentials()
  @Get('files/:owner/:folder/*name')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', REPORT_POLICY)
  async serve(
    @Param('owner', input(word)) owner: string,
    @Param('folder', input(word)) folder: string,
    @Param('name', input(fileName)) name: string | string[],
    @Req() request: ActorRequest,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<StreamableFile> {
    const path = Array.isArray(name) ? name.join('/') : name;
    const kept = folder === 'images' ? CHECK_FOLDER_FILE.exec(path) : null;
    const pass = cookieValue(request.headers.cookie, REPORT_COOKIE);
    const signedIn = (await this.auth.check(request.headers)).allowed;
    if (!signedIn && !(kept && this.passes.covers(pass, owner, kept[1]))) {
      throw new UnauthorizedException('log in first');
    }
    // A file of a check folder is read inside that folder, so a pass for one report never reaches another folder through `..`.
    const root = this.folderOf(owner, folder);
    const file = kept ? await fileInside(join(root, kept[1]), kept[2]) : await fileInside(root, path);
    if (file === null) {
      throw new NotFoundException('file is missing');
    }
    if (signedIn && kept?.[2] === REPORT_PAGE) {
      setReportPassCookie(response, this.passes.grant(pass, owner, kept[1]));
    }
    const { type, inline } = fileKind(file, folder === 'images' ? 'images' : 'attachments');
    return new StreamableFile(createReadStream(file), {
      type,
      disposition: inline ? 'inline' : 'attachment',
    });
  }

  /** Every file one check kept, as one zip. A check that kept nothing is not found. */
  @Get('runs/:key/check-files/:attempt/:repo/:index/archive')
  async archive(
    @Param('key', input(word)) key: string,
    @Param('attempt', input(number)) attempt: string,
    @Param('repo', input(repoName)) repo: string,
    @Param('index', input(number)) index: string,
  ): Promise<StreamableFile> {
    const files = await this.keptFiles(key, { attempt: +attempt, repo, index: +index });
    if (files.length === 0) {
      throw new NotFoundException('file is missing');
    }
    const pieces = zipOf(files.map((file) => ({ name: file.name, read: () => readFile(file.path) })));
    return new StreamableFile(Readable.from(pieces, { objectMode: false }), {
      type: 'application/zip',
      disposition: `attachment; filename="${`${key}-check-${index}-files.zip`.replace(/[^\w.-]/g, '_')}"`,
    });
  }

  private async keptFiles(key: string, at: { attempt: number; repo: string; index: number }) {
    try {
      return await checkFolderFiles(this.config, key, at);
    } catch (error) {
      if (error instanceof SwarmloopError) return [];
      throw error;
    }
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
