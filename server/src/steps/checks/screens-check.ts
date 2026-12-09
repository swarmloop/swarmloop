import { basename } from 'path';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { RequiredCheckFailed } from '../../environment/project/environments';
import { repositoryScreens } from '../../environment/screens/repository-screens';
import type { ScreenCapture } from '../shared/screens/screen-capture';
import { checkedPages } from '../shared/screens/checked-pages';

/** The name a failed capture goes by in the failed checks. */
const SCREENS_CHECK = 'screens';

/**
 * Captures the pages the brief asked to check, once every other check is green: one capture for each repository whose
 * committed manifest names screens and has one of the named pages. No named page, or a project without screens,
 * makes no call. A page that rendered and failed is a failed check named `screens` with the capture
 * log; an unreachable renderer throws and is not caught here.
 */
export async function captureScreens(
  capture: ScreenCapture,
  run: { key: string; attempt: number },
  mounts: SandboxMount[],
  names: string[],
): Promise<void> {
  const failures: { repo: string; log: string }[] = [];
  for (const mount of mounts) {
    const environment = (await repositoryScreens(mount.hostPath))?.environment;
    if (!environment) {
      continue;
    }
    const pages = checkedPages(environment.screens, names);
    if (pages.length === 0) {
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
