import { readdir, readFile } from 'fs/promises';
import { join } from 'path';
import type { AppConfig } from '../../../config/env/env';
import { briefFolderPath } from '../../../core/files/brief-folders';
import type { ColorScheme } from '../../../contract/documents/run-files';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { screenSchemes } from '../../../environment/project/screens-schema';
import { repositoryScreens } from '../../../environment/screens/repository-screens';
import type { ScreenPage, ScreenSize } from '../../../environment/image/manifest-types';
import { imagesDir } from '../../../history/files/run-paths';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import type { RunRepository } from '../../../history/runs/run.repository';
import { plannedFiles } from '../planning/current-plan';
import { StarterBriefing } from '../starters/starter-briefing';
import { gitOrNull, meetingWithBase } from './base-git';
import { approvedLooks, lookPicturePath } from './approved-looks';
import { checkedPages } from './checked-pages';
import { designFiles } from './design-files';

/**
 * A page whose look is judged in the run, with what it is judged against: the render of the mockup its own work drew at
 * each of the page's sizes in each scheme, or each approved picture, paired with its own size and scheme when it names
 * them and else with the page's first size in the scheme the picture shows. A render of a state look names its state.
 */
export interface LookPage {
  page: string;
  renders: { width: number; height: number; scheme: ColorScheme; path: string; state?: string }[];
  /** The paths of the approved pictures of the page as the run sees them, the whole page and its pieces; unset for a page judged against a mockup. */
  pictures?: string[];
}

interface LookDeps {
  config: AppConfig;
  runs: Pick<RunRepository, 'findById' | 'childRuns'>;
  documents: DocumentRepository;
}

const IMAGES_MOUNT = briefFolderPath('images');

/** The run at the top of a run's parent chain: the run whose prompt names the base. */
async function rootOf(runs: LookDeps['runs'], run: RunEntity): Promise<RunEntity> {
  let top = run;
  while (typeof top.parentRunId === 'number') {
    const parent = await runs.findById(top.parentRunId);
    if (!parent) {
      break;
    }
    top = parent;
  }
  return top;
}

/** Whether the mockup in the worktree is not the one on the base: other content, or no file there. No base: never. */
async function differsFromBase(tree: string, prompt: string | null, path: string): Promise<boolean> {
  const meeting = await meetingWithBase(tree, prompt);
  const mine = await readFile(join(tree, path), 'utf8').catch(() => null);
  if (!meeting || mine === null) {
    return false;
  }
  return (await gitOrNull(tree, ['show', `${meeting.base}:${path}`])) !== mine;
}

/** The plan rounds of the run, newest first. */
async function planRounds(config: AppConfig, key: string): Promise<string[]> {
  const rounds = await readdir(join(imagesDir(config, key), 'plan')).catch(() => [] as string[]);
  return rounds.sort((a, b) => Number(b) - Number(a));
}

/** The newest render of the page's mockup, or of its committed mockup as a reference, at each size the page has in each scheme. */
async function mockupRenders(
  config: AppConfig,
  key: string,
  page: ScreenPage,
  schemes: ColorScheme[],
): Promise<LookPage['renders']> {
  const rounds = await planRounds(config, key);
  const renders: LookPage['renders'] = [];
  for (const { width, height } of page.sizes) {
    for (const scheme of schemes) {
      for (const round of rounds) {
        const files = await readdir(join(imagesDir(config, key), 'plan', round)).catch(() => [] as string[]);
        const file = ['mockup', 'reference']
          .map((kind) => `${kind}-${page.name}-${width}x${height}-${scheme}.png`)
          .find((name) => files.includes(name));
        if (file) {
          renders.push({ width, height, scheme, path: join(IMAGES_MOUNT, 'plan', round, file) });
          break;
        }
      }
    }
  }
  return renders;
}

/** An approved picture a look is judged by: its file as the run sees it, the scheme it shows, and the state and size a drawn picture names. */
interface PictureLook {
  path: string;
  scheme: ColorScheme;
  state?: string;
  width?: number;
  height?: number;
}

/** The render of a picture: at its own size when it has both width and height, else at the page's first size; with its state only when it has one. */
function pictureRender(first: ScreenSize, look: PictureLook): LookPage['renders'][number] {
  const own =
    look.width !== undefined && look.height !== undefined
      ? { width: look.width, height: look.height }
      : { width: first.width, height: first.height };
  return {
    ...own,
    scheme: look.scheme,
    path: look.path,
    ...(look.state !== undefined ? { state: look.state } : {}),
  };
}

/** A checked page judged against each approved picture of the run or of an epic above it, as `pictureRender` pairs each. */
function pictureLook(page: ScreenPage, pictures: PictureLook[]): LookPage {
  const first = page.sizes[0];
  return {
    page: page.name,
    pictures: pictures.map(({ path }) => path),
    renders: pictures.map((look) => pictureRender(first, look)),
  };
}

/**
 * The pages whose look is judged in this run: a checked page with an approved picture of the run or of a run above it,
 * whoever drew what, and a checked page whose mockup file the run's plan items or its own task list, while that file
 * differs from the base of the run's root. Every other run judges no look.
 */
export async function judgedLooks(
  deps: LookDeps,
  run: RunEntity,
  mounts: SandboxMount[],
  pageNames: string[],
): Promise<LookPage[]> {
  if (pageNames.length === 0) {
    return [];
  }
  const listed = [
    ...(await plannedFiles(deps.documents, run.key)),
    ...(await new StarterBriefing(deps.runs, deps.documents).ownFiles(run)),
  ];
  const { prompt } = await rootOf(deps.runs, run);
  const pictured = await approvedLooks(run, deps);
  const looks: LookPage[] = [];
  for (const mount of mounts) {
    const environment = (await repositoryScreens(mount.hostPath))?.environment;
    if (!environment) {
      continue;
    }
    for (const page of checkedPages(environment.screens, pageNames)) {
      const pictures = pictured
        .filter((look) => look.page === page.name)
        .map((look) => ({
          path: lookPicturePath(run, look),
          scheme: look.scheme,
          state: look.state,
          width: look.width,
          height: look.height,
        }));
      if (pictures.length > 0) {
        looks.push(pictureLook(page, pictures));
        continue;
      }
      const path = designFiles(environment).mockupPath(page.name);
      if (listed.includes(path) && (await differsFromBase(mount.hostPath, prompt, path))) {
        looks.push({
          page: page.name,
          renders: await mockupRenders(deps.config, run.key, page, screenSchemes(environment.screens)),
        });
      }
    }
  }
  return looks;
}
