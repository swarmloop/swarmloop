import { BadRequestException, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { existsSync, readdirSync } from 'fs';
import { chmod, copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'fs/promises';
import { basename, join, resolve, sep } from 'path';
import { AppConfig } from '../../config/env/env';
import type { AttachmentRef } from '../../contract/documents/attachments';
import { Clock } from '../../core/clock';
import { cleanFileName } from '../../core/files/clean-file-name';
import { KeyedQueue } from '../../core/runtime/concurrency/keyed-queue';
import { attachmentsDir, checkFilesDir, imagesDir, uploadsDir } from './run-paths';

const DAY_MS = 86_400_000;
const UPLOAD_ID = /^[0-9a-f]{32}$/;

/** What stays of one staged upload: when it came, and where it went once a run took it. */
interface StagedMeta {
  at: number;
  ref: AttachmentRef;
  key?: string;
}

/** The staged folder of an upload id: the id must be one this store made, and the folder must lie inside the uploads folder. */
function stagedDirOf(uploads: string, id: unknown): string {
  const dir = typeof id === 'string' && UPLOAD_ID.test(id) ? resolve(uploads, id) : null;
  if (!dir || !dir.startsWith(`${resolve(uploads)}${sep}`)) {
    throw new BadRequestException(`the file ${String(id)} is not known. Send it again.`);
  }
  return dir;
}

/** The files of a run: staged when uploaded, moved into the run's read-only attachments folder when it takes them. */
@Injectable()
export class AttachmentStore {
  private readonly queue = new KeyedQueue({ owner: 'AttachmentStore' });

  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  /** The queued writes end before the database closes, and a later write is refused. */
  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }

  /** Keeps the bytes under a new id. The name is cleaned the way a brief's name is. */
  async stage(name: string, bytes: Buffer): Promise<AttachmentRef> {
    if (typeof name !== 'string') {
      throw new BadRequestException('name is missing');
    }
    const id = randomUUID().replaceAll('-', '');
    // The bytes come from a request body: only a real Buffer is kept, anything else is an empty file.
    const data = Buffer.isBuffer(bytes) ? bytes : Buffer.alloc(0);
    const ref = { id, name: basename(cleanFileName(name, 'file')), size: data.byteLength };
    const dir = stagedDirOf(uploadsDir(this.config), id);
    await mkdir(join(dir, 'file'), { recursive: true, mode: 0o755 });
    await chmod(join(dir, 'file'), 0o755);
    await chmod(dir, 0o755);
    await this.writeReadable(join(dir, 'file', ref.name), data);
    await this.writeMeta(id, { at: this.clock.now(), ref });
    return ref;
  }

  /**
   * Moves the staged files into the run's attachments folder. A file the same run already took answers again with
   * the same ref, so a replayed command is safe; a file that is unknown, or taken by another run, is refused. A file
   * that `shared` took is copied instead and stays with `shared`: the files of a chat go on a task and stay in the chat.
   */
  claim(key: string, ids: readonly string[] | undefined, shared?: string): Promise<AttachmentRef[]> {
    const wanted: string[] = [
      ...new Set<string>(
        Array.isArray(ids) ? (ids as readonly unknown[]).filter((id): id is string => typeof id === 'string') : [],
      ),
    ];
    if (wanted.length === 0) {
      return Promise.resolve([]);
    }
    return this.queue.run(key, () => this.claimAll(key, wanted, shared));
  }

  /**
   * Copies the named files of one key's attachments folder into another key's folder, with the same names. An earlier
   * copy is replaced and the source stays in place.
   */
  copy(fromKey: string, toKey: string, names: readonly string[]): Promise<void> {
    return this.queue.run(toKey, () => this.copyAll(fromKey, toKey, names));
  }

  /**
   * Copies the named files of one key's attachments folder into another key's folder, with the same names, and leaves
   * out a file whose source is gone. The source stays in place, so a replayed copy changes nothing.
   */
  copyPresent(fromKey: string, toKey: string, names: readonly string[]): Promise<void> {
    return this.queue.run(toKey, () => this.copyAll(fromKey, toKey, this.present(fromKey, names)));
  }

  /**
   * Copies one picture of a run (`<step>/<round>/<file>` in its images folder) into one key's attachments folder as
   * `name`, so a chat can show it. The run's picture stays in place.
   */
  copyImage(runKey: string, picture: string, toKey: string, name: string): Promise<void> {
    return this.queue.run(toKey, async () => {
      const source = resolve(imagesDir(this.config, runKey), picture);
      if (!source.startsWith(`${imagesDir(this.config, runKey)}${sep}`)) {
        throw new BadRequestException('the picture is not in the run images');
      }
      const target = attachmentsDir(this.config, toKey);
      await mkdir(target, { recursive: true, mode: 0o755 });
      await chmod(target, 0o755);
      await copyFile(source, join(target, basename(name)));
      await chmod(join(target, basename(name)), 0o644);
    });
  }

  /**
   * Copies one file of one key's attachments folder into another key's folder as `name`, so the copy keeps its own name.
   * An earlier copy is replaced and the source stays in place. It answers the copy's size in bytes, or null when the
   * source is not a file there, or when `fromKey` is not a run key.
   */
  copyAs(fromKey: string, toKey: string, file: string, name: string): Promise<number | null> {
    return this.queue.run(toKey, () => this.copyOne(fromKey, toKey, file, name));
  }

  /** Removes the named files from one key's attachments folder; a file that is not there stays gone. */
  drop(key: string, names: readonly string[]): Promise<void> {
    return this.queue.run(key, async () => {
      for (const name of names) {
        await rm(join(attachmentsDir(this.config, key), basename(name)), { force: true });
      }
    });
  }

  /** Writes one text file into one key's attachments folder, read only, after the earlier writes to that folder. */
  write(key: string, name: string, text: string): Promise<void> {
    return this.queue.run(key, () => this.writeText(key, basename(name), text));
  }

  /** The names of the files a run has, in order. It reads without waiting: every agent launch asks, and a wait would move the launches of concurrent steps against each other. */
  names(key: string): string[] {
    try {
      return readdirSync(attachmentsDir(this.config, key)).sort();
    } catch {
      return [];
    }
  }

  /** Whether a run has pictures: the same rule as the launch, which mounts the images folder only when it has entries. It reads without waiting, as `names` does. */
  hasImages(key: string): boolean {
    try {
      return readdirSync(imagesDir(this.config, key)).length > 0;
    } catch {
      return false;
    }
  }

  /** Whether the run's checks kept files (screenshots, videos, traces) under its images folder. It reads without waiting, as `hasImages` does. */
  hasCheckFiles(key: string): boolean {
    try {
      return readdirSync(checkFilesDir(this.config, key)).length > 0;
    } catch {
      return false;
    }
  }

  /** Removes the staged uploads that are more than a day old. */
  async sweepStale(): Promise<void> {
    let ids: string[];
    try {
      ids = await readdir(uploadsDir(this.config));
    } catch {
      return;
    }
    for (const id of ids) {
      const meta = UPLOAD_ID.test(id) ? await this.readMeta(id) : null;
      const age = meta ? this.clock.now() - meta.at : Infinity;
      if (age > DAY_MS) {
        await rm(stagedDirOf(uploadsDir(this.config), id), { recursive: true, force: true });
      }
    }
  }

  private async writeText(key: string, name: string, text: string): Promise<void> {
    const dir = attachmentsDir(this.config, key);
    await mkdir(dir, { recursive: true, mode: 0o755 });
    await chmod(dir, 0o755);
    await this.writeReadable(join(dir, name), Buffer.from(text, 'utf8'));
  }

  private async claimAll(key: string, ids: string[], shared: string | undefined): Promise<AttachmentRef[]> {
    const metas = await Promise.all(ids.map((id) => this.known(id, key, shared)));
    const refs: AttachmentRef[] = [];
    for (const meta of metas) {
      if (meta.key === key) refs.push(meta.ref);
      else
        refs.push(meta.key === undefined ? await this.adopt(key, meta) : await this.lend(shared as string, key, meta));
    }
    return refs;
  }

  private present(key: string, names: readonly string[]): string[] {
    const source = attachmentsDir(this.config, key);
    return names.map((name) => basename(name)).filter((file) => existsSync(join(source, file)));
  }

  private async copyOne(fromKey: string, toKey: string, file: string, name: string): Promise<number | null> {
    if ((await this.regularFile(fromKey, file)) === null) return null;
    await this.prepareFolder(toKey);
    await this.copyFileAs(fromKey, toKey, file, name);
    return (await stat(join(attachmentsDir(this.config, toKey), basename(name)))).size;
  }

  /** The path of a regular file of one key's attachments folder; null for a key that is not a run key or a name that is no file. */
  private async regularFile(key: string, file: string): Promise<string | null> {
    try {
      const path = join(attachmentsDir(this.config, key), basename(file));
      return (await stat(path)).isFile() ? path : null;
    } catch {
      return null;
    }
  }

  private async copyAll(fromKey: string, toKey: string, names: readonly string[]): Promise<void> {
    await this.prepareFolder(toKey);
    for (const name of names) await this.copyFileAs(fromKey, toKey, name, name);
  }

  private async prepareFolder(key: string): Promise<void> {
    const target = attachmentsDir(this.config, key);
    await mkdir(target, { recursive: true, mode: 0o755 });
    await chmod(target, 0o755);
  }

  private async copyFileAs(fromKey: string, toKey: string, name: string, as: string): Promise<void> {
    const target = join(attachmentsDir(this.config, toKey), basename(as));
    await copyFile(join(attachmentsDir(this.config, fromKey), basename(name)), target);
    await chmod(target, 0o644);
  }

  private async known(id: string, key: string, shared: string | undefined): Promise<StagedMeta> {
    const meta = UPLOAD_ID.test(id) ? await this.readMeta(id) : null;
    if (!meta || (meta.key !== undefined && meta.key !== key && meta.key !== shared)) {
      throw new BadRequestException(`the file ${id} is not known. Send it again.`);
    }
    return meta;
  }

  private async adopt(key: string, meta: StagedMeta): Promise<AttachmentRef> {
    const target = attachmentsDir(this.config, key);
    await mkdir(target, { recursive: true, mode: 0o755 });
    await chmod(target, 0o755);
    const name = await this.freeName(target, basename(meta.ref.name));
    const staged = stagedDirOf(uploadsDir(this.config), meta.ref.id);
    await copyFile(join(staged, 'file', basename(meta.ref.name)), join(target, name));
    await chmod(join(target, name), 0o644);
    await rm(join(staged, 'file'), { recursive: true, force: true });
    const ref = { ...meta.ref, name };
    await this.writeMeta(ref.id, { at: meta.at, ref, key });
    return ref;
  }

  /** Copies a file of the shared key into the key's folder; the file stays with the shared key. */
  private async lend(shared: string, key: string, meta: StagedMeta): Promise<AttachmentRef> {
    const target = attachmentsDir(this.config, key);
    await mkdir(target, { recursive: true, mode: 0o755 });
    await chmod(target, 0o755);
    const name = await this.freeName(target, basename(meta.ref.name));
    await copyFile(join(attachmentsDir(this.config, shared), basename(meta.ref.name)), join(target, name));
    await chmod(join(target, name), 0o644);
    return { ...meta.ref, name };
  }

  /** The name, or the name with a number before its extension when the folder has it already. */
  private async freeName(dir: string, name: string): Promise<string> {
    const taken = new Set(await readdir(dir));
    const dot = name.lastIndexOf('.');
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let candidate = name;
    for (let n = 2; taken.has(candidate); n += 1) {
      candidate = `${stem}-${n}${extension}`;
    }
    return candidate;
  }

  private async writeReadable(path: string, bytes: Buffer): Promise<void> {
    await writeFile(path, bytes);
    await chmod(path, 0o644);
  }

  private async readMeta(id: string): Promise<StagedMeta | null> {
    try {
      const dir = stagedDirOf(uploadsDir(this.config), id);
      await stat(dir);
      return JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')) as StagedMeta;
    } catch {
      return null;
    }
  }

  private writeMeta(id: string, meta: StagedMeta): Promise<void> {
    return writeFile(join(stagedDirOf(uploadsDir(this.config), id), 'meta.json'), JSON.stringify(meta));
  }
}
