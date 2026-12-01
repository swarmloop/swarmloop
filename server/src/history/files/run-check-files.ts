import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'fs/promises';
import { extname, join } from 'path';
import type { AppConfig } from '../../config/env/env';
import { fileRoute, type RunCheckFileKind, type RunCheckFileView } from '../../contract/documents/run-files';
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
};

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
    command: at.command,
    kind,
    name,
    path: fileRoute(key, 'images', route),
  };
}

/**
 * Moves the images, videos and traces a check wrote in `folder` into the run, records the check's command next to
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

async function subfolders(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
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
  const attempts = (await subfolders(base)).filter((name) => /^\d+$/.test(name)).sort((a, b) => +a - +b);
  for (const attempt of attempts) {
    for (const encoded of await subfolders(join(base, attempt))) {
      const repoDir = join(base, attempt, encoded);
      const indexes = (await subfolders(repoDir)).filter((name) => /^\d+$/.test(name)).sort((a, b) => +a - +b);
      for (const index of indexes) {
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
