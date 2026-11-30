import { readFile } from 'fs/promises';
import { basename, join } from 'path';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { RequiredCheckFailed } from '../../environment/project/environments';
import { fromSwarmloop, readEnvironmentConfig, SWARMLOOP_FILE } from '../../environment/project/config';
import { baseBranch, baseRef } from '../../git/base-ref';
import { git } from '../../git/git';
import type { ScreenCapture } from '../shared/screens/screen-capture';
import { touchedPages } from '../shared/screens/touched-pages';

/** The name a failed capture goes by in the failed checks. */
const SCREENS_CHECK = 'screens';

async function namesScreens(mount: SandboxMount): Promise<boolean> {
  try {
    return fromSwarmloop(await readFile(join(mount.hostPath, SWARMLOOP_FILE), 'utf8')).screens !== undefined;
  } catch {
    return false;
  }
}

/** The files the branch changes against its base, working tree and new files included. None without a base. */
async function changedFiles(cwd: string, prompt: string | null): Promise<string[]> {
  const base = await baseRef(cwd, baseBranch(prompt));
  if (!base) {
    return [];
  }
  const mergeBase = await git(['-C', cwd, 'merge-base', base, 'HEAD']);
  const tracked = await git(['-C', cwd, 'diff', '--name-only', mergeBase]);
  const untracked = await git(['-C', cwd, 'ls-files', '--others', '--exclude-standard']);
  return `${tracked}\n${untracked}`.split('\n').filter((name) => name.length > 0);
}

/**
 * Captures the named pages a change touches, once every other check is green: one capture for each repository whose
 * committed manifest names screens and whose changed files are in one of their pages. A project without screens
 * reads no git and makes no call. A page that rendered and failed is a failed check named `screens` with the capture
 * log; an unreachable renderer throws and is not caught here.
 */
export async function captureScreens(
  capture: ScreenCapture,
  run: { key: string; prompt: string | null; attempt: number },
  mounts: SandboxMount[],
): Promise<void> {
  const failures: { repo: string; log: string }[] = [];
  for (const mount of mounts) {
    if (!(await namesScreens(mount))) {
      continue;
    }
    const environment = await readEnvironmentConfig(mount.hostPath);
    const pages = touchedPages(environment?.screens, await changedFiles(mount.hostPath, run.prompt));
    if (!environment || pages.length === 0) {
      continue;
    }
    const done = await capture.capturePages({
      key: run.key,
      step: 'checks',
      round: String(run.attempt),
      tree: mount.hostPath,
      environment,
      pages: pages.map((page) => page.name),
    });
    if (!done.ok) {
      failures.push({ repo: basename(mount.hostPath), log: done.log });
    }
  }
  if (failures.length > 0) {
    throw new RequiredCheckFailed(
      failures.map((item) => `${item.repo}: the pages did not render (${SCREENS_CHECK}):\n${item.log}`).join('\n\n'),
      failures.map((item) => ({ repo: item.repo, command: SCREENS_CHECK, tail: item.log })),
    );
  }
}
