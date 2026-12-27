import type { AppConfig } from '../../../config/env/env';
import type { ColorScheme } from '../../../contract/documents/run-files';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { repositoryScreens } from '../../../environment/screens/repository-screens';
import type { ScreenPage, ScreenSize } from '../../../environment/image/manifest-types';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import type { RunRepository } from '../../../history/runs/run.repository';
import { heldLooks, lookPicturePath } from './approved-looks';
import { checkedPages } from './checked-pages';

/**
 * A page whose look is judged in the run, with what it is judged against: each approved picture, paired with its own
 * size and scheme when it names them and else with the page's first size in the scheme the picture shows. A render of
 * a state look names its state.
 */
export interface LookPage {
  page: string;
  renders: { width: number; height: number; scheme: ColorScheme; path: string; state?: string }[];
  /** The paths of the approved pictures of the page as the run sees them, the whole page and its pieces. */
  pictures?: string[];
}

interface LookDeps {
  config: AppConfig;
  runs: Pick<RunRepository, 'findById'>;
  documents: DocumentRepository;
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
 * The pages whose look is judged in this run: each checked page with a held approved picture of the run or of a run
 * above it (see `heldLooks`), whoever drew what. A checked page with no approved picture judges no look.
 */
export async function judgedLooks(
  deps: LookDeps,
  run: RunEntity,
  mounts: SandboxMount[],
  repos: string[],
  pageNames: string[],
): Promise<LookPage[]> {
  if (pageNames.length === 0) {
    return [];
  }
  const pictured = await heldLooks(deps, run, mounts, repos);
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
      }
    }
  }
  return looks;
}
