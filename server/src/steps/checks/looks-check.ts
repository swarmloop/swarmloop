import { basename } from 'path';
import type { AppConfig } from '../../config/env/env';
import { briefFolderPath } from '../../core/files/brief-folders';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { RequiredCheckFailed } from '../../environment/project/environments';
import type { ScreenPage } from '../../environment/image/manifest-types';
import { repositoryScreens } from '../../environment/screens/repository-screens';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import { approvedLooks, type ApprovedLook } from '../shared/screens/approved-looks';
import { pageScreenshotName, stateScreenshotName } from '../shared/screens/look-files';
import { pageScreenshotPath, stateScreenshotPath } from '../shared/screens/look-screenshots';

/** The name a failed look goes by in the failed checks. */
const LOOKS_CHECK = 'looks';

const IMAGES_MOUNT = briefFolderPath('images');

interface LooksDeps {
  config: AppConfig;
  runs: Pick<RunRepository, 'findById'>;
  documents: DocumentRepository;
}

/** The run's own check attempt that kept the state screenshots, and the screens round that wrote the page screenshots. */
interface Rounds {
  checkFiles: number;
  screens: number;
}

/** The screens of one repository whose committed `.swarmloop.json` names pages. */
interface CommittedScreens {
  repo: string;
  pages: ScreenPage[];
}

async function committedScreens(mounts: SandboxMount[]): Promise<CommittedScreens[]> {
  const found: CommittedScreens[] = [];
  for (const mount of mounts) {
    const pages = (await repositoryScreens(mount.hostPath))?.environment.screens?.pages;
    if (pages) found.push({ repo: basename(mount.hostPath), pages });
  }
  return found;
}

/** The page of the committed screens of the first repository that names it. */
function pageNamed(found: CommittedScreens[], name: string): ScreenPage | undefined {
  return found.flatMap(({ pages }) => pages).find((page) => page.name === name);
}

/** The size a look is checked at: the one it names, else the page's first size, as a picture is paired in a judgement. */
function sizeOf(look: ApprovedLook, page: ScreenPage): { width: number; height: number } {
  if (look.width !== undefined && look.height !== undefined) return { width: look.width, height: look.height };
  const first = page.sizes[0];
  return { width: first.width, height: first.height };
}

/** Whether the path the lookup found lies in the folder of this round or attempt, and not in an older one. */
function inFolder(path: string | null, folder: string): boolean {
  return path !== null && path.startsWith(folder);
}

/** The problem lines of one approved look: its page is missing from the committed screens, or its screenshot is not in this round. */
async function lookLines(
  deps: LooksDeps,
  run: { key: string },
  rounds: Rounds,
  look: ApprovedLook,
  page: ScreenPage | undefined,
): Promise<string[]> {
  if (!page) {
    return [
      `${look.page}: the run's committed .swarmloop.json screens lack this page, so its approved look cannot be checked; add the page to its screens`,
    ];
  }
  const { state } = look;
  const shot = { page: look.page, ...sizeOf(look, page), scheme: look.scheme };
  if (state !== undefined) {
    const path = await stateScreenshotPath(deps.config, run.key, { ...shot, state });
    const folder = `${IMAGES_MOUNT}/check-files/${rounds.checkFiles}/`;
    const name = stateScreenshotName({ ...shot, state });
    return inFolder(path, folder)
      ? []
      : [
          `${name} is missing: the project's browser test saves a state's screenshot in its check's artifacts folder, and the server keeps it under images/check-files/${rounds.checkFiles}/`,
        ];
  }
  const path = await pageScreenshotPath(deps.config, run.key, shot);
  const folder = `${IMAGES_MOUNT}/checks/${rounds.screens}/`;
  const name = pageScreenshotName(shot);
  return inFolder(path, folder)
    ? []
    : [`${name} is missing from images/checks/${rounds.screens}/: the screens capture of this round writes it there`];
}

/**
 * Holds every approved look of the run against a screenshot of this run's checks: a page's look against the page
 * screenshot of the screens round, a state's look against the state screenshot the browser test kept in its attempt.
 * A look whose page the run's committed screens lack, or whose screenshot is missing or left behind by an older round
 * or attempt, is a failed check named `looks`, with one line for each missing file. A run with no approved look checks nothing.
 */
export async function checkLooks(
  deps: LooksDeps,
  run: { key: string; parentRunId?: number | null },
  mounts: SandboxMount[],
  rounds: Rounds,
): Promise<void> {
  const looks = await approvedLooks(run, deps);
  if (looks.length === 0) return;
  const found = await committedScreens(mounts);
  const lines = new Set<string>();
  for (const look of looks) {
    for (const line of await lookLines(deps, run, rounds, look, pageNamed(found, look.page))) lines.add(line);
  }
  if (lines.size === 0) return;
  const tail = [...lines].join('\n');
  throw new RequiredCheckFailed(
    `The approved looks of the run are not all held against a screenshot of this run's checks (${LOOKS_CHECK}):\n${tail}`,
    [{ repo: found[0]?.repo ?? basename(mounts.at(0)?.hostPath ?? ''), command: LOOKS_CHECK, tail }],
  );
}
