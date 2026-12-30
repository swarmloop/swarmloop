import { basename } from 'path';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { CheckAnswer } from '../../agent-result/definitions/plan/research';
import type { ScreenPage } from '../../environment/image/manifest-types';
import { servicesFailureBody } from '../../environment/checks/check-failures';
import { RequiredCheckFailed } from '../../environment/project/environments';
import { repositoryScreens, treeVersion, type RepositoryScreens } from '../../environment/screens/repository-screens';
import type { ScreenCapture } from '../shared/screens/screen-capture';
import type { ApprovedLook } from '../shared/screens/approved-looks';
import { checkedPages } from '../shared/screens/checked-pages';

/** The name a failed capture goes by in the failed checks. */
const SCREENS_CHECK = 'screens';

/** The screen pages one repository's `.swarmloop.json` names, and the version of the file the checks read them from. */
export interface ReadScreens {
  repo: string;
  pages: ScreenPage[];
  /** The words that say which version was read, as the reader gives them. */
  version: string;
}

/** One mount of the visit with the screens its manifest names at the tree the visit read, null when it names none. */
interface MountRead {
  mount: SandboxMount;
  repo: string;
  found: RepositoryScreens | null;
}

/** Reads the screens of every mount of the visit once, at the tree the checks captured for it. */
async function readMounts(mounts: SandboxMount[], trees: Record<string, string>): Promise<MountRead[]> {
  const reads: MountRead[] = [];
  for (const mount of mounts) {
    const found = await repositoryScreens(mount.hostPath, trees[mount.hostPath]);
    reads.push({ mount, repo: basename(mount.hostPath), found });
  }
  return reads;
}

/** The checked pages that no repository's screens name, as the visit read them. */
function missingPages(names: string[], reads: MountRead[]): string[] {
  return names.filter((name) => !reads.some(({ found }) => found?.pages.includes(name)));
}

/**
 * The version each repository was read at. A repository whose screens the read finds none in is named by the tree the
 * checks captured for it, or by its `.swarmloop.json` as it stands when the visit captured no tree for it.
 */
function versionsOf(reads: MountRead[], trees: Record<string, string>): string {
  return reads
    .map(({ mount, repo, found }) => {
      const tree = trees[mount.hostPath];
      const version = found?.version ?? (tree ? treeVersion(tree) : 'its .swarmloop.json as it stands');
      return `${repo}: ${version}`;
    })
    .join(', ');
}

/**
 * The failed check of pages that no screens name: it says which versions were read and the two ways on. It is recorded for
 * the written repositories only, as the other failed checks are.
 */
function missingPagesFailure(
  missing: string[],
  reads: MountRead[],
  trees: Record<string, string>,
  written: Set<string>,
): RequiredCheckFailed {
  const message =
    `the checked pages ${missing.join(', ')} are not named in screens.pages (read from ${versionsOf(reads, trees)}), ` +
    `so their pictures cannot be taken. Put them back in screens.pages, or have the plan take them off the checked pages.`;
  return new RequiredCheckFailed(
    message,
    reads
      .filter(({ mount }) => written.has(mount.hostPath))
      .map(({ repo }) => ({ repo, command: SCREENS_CHECK, tail: message })),
  );
}

/**
 * The checked pages a part leaves out when no screens name them: the pages of its epic's approved looks that neither its brief
 * names nor a look the part keeps names. The epic checks them. A run that is no part has no epic's looks, so it leaves none out.
 */
export function leftOutPages(
  run: { key: string },
  looks: ApprovedLook[],
  kept: ApprovedLook[],
  brief: string[],
): string[] {
  const own = [...brief, ...kept.map((look) => look.page)];
  const inherited = looks.filter((look) => look.owner !== run.key).map((look) => look.page);
  return [...new Set(inherited)].filter((page) => !own.includes(page));
}

/** The line the checks visit says for the pages a part left out: which pages, that only the epic's picture asks for them, and that the epic checks them. */
export function leftOutLines(left: string[]): string[] {
  if (left.length === 0) return [];
  return [
    `screens: left out the checked pages ${left.join(', ')} for this part: no screens name them, and only the epic's approved ` +
      'picture asks for them, so the epic checks them.',
  ];
}

/**
 * Captures the pages the brief asked to check, once every other check is green: one capture for each written repository whose
 * screens name one of the named pages, at the tree the visit read. A named page that no repository's screens name, the screens
 * of a removed block included, is a failed check before any capture, unless `leftOut` names it: a part leaves out the page only
 * its epic's approved look asks for. No named page makes no call. A page that rendered and failed is a failed check named
 * `screens` with the capture log; an unreachable renderer throws and is not caught here.
 * Returns the pages each written repository with screens names, for the checks of the looks that follow, and the pages left out.
 */
export async function captureScreens(
  capture: ScreenCapture,
  run: { key: string; attempt: number },
  mounts: SandboxMount[],
  everyMount: SandboxMount[],
  trees: Record<string, string>,
  names: string[],
  named: CheckAnswer[],
  leftOut: string[],
): Promise<{ read: ReadScreens[]; left: string[] }> {
  const reads = await readMounts(everyMount, trees);
  const written = new Set(mounts.map((mount) => mount.hostPath));
  const missing = missingPages(names, reads);
  const left = missing.filter((page) => leftOut.includes(page));
  const failing = missing.filter((page) => !leftOut.includes(page));
  if (failing.length > 0) {
    throw missingPagesFailure(failing, reads, trees, written);
  }
  const failures: { repo: string; log: string; services: boolean }[] = [];
  const read: ReadScreens[] = [];
  for (const { mount, repo, found } of reads) {
    if (!written.has(mount.hostPath) || !found) {
      continue;
    }
    const { environment } = found;
    read.push({ repo, pages: environment.screens?.pages ?? [], version: found.version });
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
      version: found.version,
      named,
    });
    if (!done.ok) {
      failures.push({ repo, log: done.log, services: done.servicesFailed === true });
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
  return { read, left };
}
