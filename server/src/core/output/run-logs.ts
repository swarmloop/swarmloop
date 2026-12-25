import { mkdirSync } from 'fs';
import { writeFile } from 'fs/promises';
import { basename, resolve, sep } from 'path';
import { runLogsFolder } from '../files/run-folder';
import type { SandboxMount } from '../files/sandbox-mount';

/** Where a run's log folder is mounted, read-only, inside the agent sandbox. */
export const RUN_LOGS_PATH = '/work/logs';
const SUFFIX = '-log.txt';
/** A name part holds no separator, so a file stays in its run's log folder whatever the caller passed. */
const SAFE_PART = /^[\w.-]*$/;

function invalid(): Error {
  return new Error('run log name is invalid');
}

/** The folder that holds the whole logs of one run and nothing else. */
export function runLogDir(root: string, key: string): string {
  if (!key || !SAFE_PART.test(key)) {
    throw invalid();
  }
  return runLogsFolder(root, key);
}

function ensureDir(root: string, key: string): string {
  const dir = runLogDir(root, key);
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  return dir;
}

/** Where the file of one whole log of a run is, whether or not it exists yet. Nothing is created. */
export function runLogFile(root: string, key: string, name: string): string {
  if (!SAFE_PART.test(name)) {
    throw invalid();
  }
  const dir = runLogDir(root, key);
  const file = resolve(dir, `${name}${SUFFIX}`);
  if (!file.startsWith(`${dir}${sep}`)) {
    throw invalid();
  }
  return file;
}

/** The file of one whole log of a run, to write. The run's log folder is created. */
export function runLogPath(root: string, key: string, name: string): string {
  ensureDir(root, key);
  return runLogFile(root, key, name);
}

/** The path an agent opens a run log at, inside the sandbox. */
export function runLogContainerPath(file: string): string {
  return `${RUN_LOGS_PATH}/${basename(file)}`;
}

/** The read-only mount of the run's log folder. The folder is created. */
export function runLogMount(root: string, key: string): SandboxMount {
  return { hostPath: ensureDir(root, key), containerPath: RUN_LOGS_PATH, readonly: true };
}

/**
 * The end of a log that is handed to an agent. When lines were left out, a first line says how many and where the whole
 * log is. `total` counts every line of the whole log.
 */
export function markedTail(
  window: readonly string[],
  total: number,
  maxLines: number,
  maxChars: number,
  file: string,
): string {
  const kept = window.slice(-maxLines).join('\n').slice(-maxChars);
  const omitted = total - kept.split('\n').length;
  return omitted <= 0
    ? kept
    : `… ${omitted} earlier lines not shown; the whole output: ${runLogContainerPath(file)}\n${kept}`;
}

const KEPT_LINES = 60;
const KEPT_CHARS = 2000;

/** Keeps the tail of a finished output that is named `what`, and writes the whole of it to the run log file of that name when part is left out. */
export type TailKeeper = (what: string, text: string) => Promise<string>;

/**
 * The end of a finished output that is handed to an agent. When part of it is left out, the whole is written to `file`
 * before this returns, and the tail starts with a line that says how much is left out and where the whole is.
 */
export async function keptTail(text: string, file: string): Promise<string> {
  const lines = text.split('\n');
  const kept = markedTail(lines, lines.length, KEPT_LINES, KEPT_CHARS, file);
  if (kept === text) {
    return text;
  }
  await writeFile(file, text);
  return kept.startsWith('… ')
    ? kept
    : `… part of a line not shown; the whole output: ${runLogContainerPath(file)}\n${kept}`;
}
