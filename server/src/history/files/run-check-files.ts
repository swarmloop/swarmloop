import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'fs/promises';
import { extname, join } from 'path';
import type { AppConfig } from '../../config/env/env';
import {
  archiveRoute,
  fileRoute,
  type CheckFolderAt,
  type RunCheckFileKind,
  type RunCheckFileView,
  type RunReportView,
} from '../../contract/documents/run-files';
import { numberedSubfolders, subfolders } from './subfolders';
import { checkFilesDir } from './run-paths';

const KINDS: Record<string, RunCheckFileKind> = {
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.webm': 'video',
  '.mp4': 'video',
  '.zip': 'trace',
  '.html': 'page',
  '.htm': 'page',
  '.json': 'data',
  '.txt': 'text',
  '.md': 'text',
  '.log': 'text',
  '.csv': 'text',
};

/** The file of a kept folder that makes it a report, at the folder's root. */
export const REPORT_PAGE = 'index.html';

interface CheckAt {
  attempt: number;
  repo: string;
  index: number;
  command: string;
}

/** A path inside a folder, as the files it holds; links and folders are left out. */
async function filesIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .sort();
}

function placeOf(config: AppConfig, key: string, at: Pick<CheckAt, 'attempt' | 'repo'>): string {
  return join(checkFilesDir(config, key), String(at.attempt), encodeURIComponent(at.repo));
}

function viewOf(key: string, at: CheckAt, kind: RunCheckFileKind, name: string): RunCheckFileView {
  const route = ['check-files', String(at.attempt), encodeURIComponent(at.repo), String(at.index), name].join('/');
  return {
    attempt: at.attempt,
    repo: at.repo,
    index: at.index,
    command: at.command,
    kind,
    name,
    path: fileRoute(key, 'images', route),
  };
}

/**
 * Moves the images, videos, traces, pages, data and text files a check wrote in `folder` into the run, records the check's command next to
 * them and removes `folder`. Every other file is counted in `skipped`. A missing folder keeps nothing.
 */
export async function keepCheckFiles(
  config: AppConfig,
  key: string,
  at: CheckAt,
  folder: string,
): Promise<{ kept: RunCheckFileView[]; skipped: number }> {
  const names = await filesIn(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!names) return { kept: [], skipped: 0 };
  const place = placeOf(config, key, at);
  const target = join(place, String(at.index));
  await rm(target, { recursive: true, force: true });
  const kept: RunCheckFileView[] = [];
  for (const name of names) {
    const kind = KINDS[extname(name).toLowerCase()];
    if (!kind) continue;
    await mkdir(join(target, name, '..'), { recursive: true });
    await copyFile(join(folder, name), join(target, name));
    kept.push(viewOf(key, at, kind, name));
  }
  await mkdir(place, { recursive: true });
  await writeFile(`${target}.json`, JSON.stringify({ command: at.command }));
  await rm(folder, { recursive: true, force: true });
  return { kept, skipped: names.length - kept.length };
}

async function commandOf(index: string): Promise<string> {
  const text = await readFile(`${index}.json`, 'utf8').catch(() => '{}');
  try {
    const command = (JSON.parse(text) as { command?: unknown }).command;
    return typeof command === 'string' ? command : '';
  } catch {
    return '';
  }
}

/** Every file the checks of a run kept, by attempt, repository, check index and name. */
export async function listRunCheckFiles(config: AppConfig, key: string): Promise<RunCheckFileView[]> {
  const base = checkFilesDir(config, key);
  const found: RunCheckFileView[] = [];
  for (const attempt of await numberedSubfolders(base)) {
    for (const encoded of await subfolders(join(base, attempt))) {
      const repoDir = join(base, attempt, encoded);
      for (const index of await numberedSubfolders(repoDir)) {
        const at = {
          attempt: +attempt,
          repo: decodeURIComponent(encoded),
          index: +index,
          command: await commandOf(join(repoDir, index)),
        };
        for (const name of await filesIn(join(repoDir, index))) {
          const kind = KINDS[extname(name).toLowerCase()];
          if (kind) found.push(viewOf(key, at, kind, name));
        }
      }
    }
  }
  return found;
}

/** The kept folders that are reports: the ones whose files hold an `index.html` at their root. The newest attempt first, then the highest check. */
export function reportsOf(key: string, files: readonly RunCheckFileView[]): RunReportView[] {
  return files
    .filter((file) => file.name === REPORT_PAGE)
    .map((file) => ({
      attempt: file.attempt,
      repo: file.repo,
      index: file.index,
      command: file.command,
      path: file.path,
      archive: archiveRoute(key, file),
    }))
    .sort((a, b) => b.attempt - a.attempt || b.index - a.index);
}

/** The names and paths of every file one kept check folder holds; none for a folder that is not there. */
export async function checkFolderFiles(
  config: AppConfig,
  key: string,
  at: CheckFolderAt,
): Promise<{ name: string; path: string }[]> {
  const folder = join(placeOf(config, key, at), String(at.index));
  const names = await filesIn(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return names.map((name) => ({ name, path: join(folder, name) }));
}
