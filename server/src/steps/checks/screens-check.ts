import { basename } from 'path';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { ScreenPage } from '../../environment/image/manifest-types';
import { servicesFailureBody } from '../../environment/checks/check-failures';
import { RequiredCheckFailed } from '../../environment/project/environments';
import { repositoryScreens } from '../../environment/screens/repository-screens';
import type { ScreenCapture } from '../shared/screens/screen-capture';
import { checkedPages } from '../shared/screens/checked-pages';

/** The name a failed capture goes by in the failed checks. */
const SCREENS_CHECK = 'screens';

/** The screen pages one repository's committed `.swarmloop.json` names, as the capture of the checks step read them. */
export interface CommittedScreens {
  repo: string;
  pages: ScreenPage[];
}

/**
 * Captures the pages the brief asked to check, once every other check is green: one capture for each repository whose
 * committed manifest names screens and has one of the named pages. No named page, or a project without screens,
 * makes no call. A page that rendered and failed is a failed check named `screens` with the capture
 * log; an unreachable renderer throws and is not caught here. Returns the pages each repository with screens names,
 * the one read of the committed manifests of the step, for the checks of the looks that follow.
 */
export async function captureScreens(
  capture: ScreenCapture,
  run: { key: string; attempt: number },
  mounts: SandboxMount[],
  names: string[],
): Promise<CommittedScreens[]> {
  const failures: { repo: string; log: string; services: boolean }[] = [];
  const committed: CommittedScreens[] = [];
  for (const mount of mounts) {
    const environment = (await repositoryScreens(mount.hostPath))?.environment;
    if (!environment) {
      continue;
    }
    committed.push({ repo: basename(mount.hostPath), pages: environment.screens?.pages ?? [] });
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
      failures.push({ repo: basename(mount.hostPath), log: done.log, services: done.servicesFailed === true });
    }
  }
  if (failures.length > 0) {
    // A services failure is said first, as the checks that needed the services say it.
    const ordered = [...failures.filter((item) => item.services), ...failures.filter((item) => !item.services)];
    throw new RequiredCheckFailed(
      ordered
        .map((item) =>
          item.services
            ? servicesFailureBody(item.repo, item.log)
            : `${item.repo}: the pages did not render (${SCREENS_CHECK}):\n${item.log}`,
        )
        .join('\n\n'),
      ordered.map((item) => ({
        repo: item.repo,
        command: SCREENS_CHECK,
        tail: item.log,
        ...(item.services ? { services: true } : {}),
      })),
    );
  }
  return committed;
}
