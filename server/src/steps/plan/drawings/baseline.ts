import { stat } from 'fs/promises';
import { join } from 'path';
import { repositoryScreens } from '../../../environment/screens/repository-screens';
import { screenSchemes } from '../../../environment/project/sections/screens-schema';
import { imagesDir } from '../../../history/files/run-paths';
import { checkedPages } from '../../shared/screens/checked-pages';
import { pageScreenshotName } from '../../shared/screens/look-files';
import type { DrawingRender } from './draw';
import { agentImagePath, imageRelativePath } from './image-path';

/** The round the baseline is kept under: the page as it is now is the same on every visit of the run, so it is captured once. */
const BASELINE_ROUND = 'baseline';

/** The names of the screenshots the capture of the pages writes: each size of each existing page in each scheme. */
function expectedNames(render: DrawingRender, pages: string[]): string[] {
  const screens = render.environment.screens;
  const schemes = screenSchemes(screens);
  return checkedPages(screens, pages).flatMap((page) =>
    page.sizes.flatMap((size) => schemes.map((scheme) => pageScreenshotName({ page: page.name, ...size, scheme }))),
  );
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (file) => file.isFile(),
    () => false,
  );
}

/**
 * The page as it is now, in each size and scheme, that a drawing of the page starts from, as the agent sees it. The
 * capture runs once per run: when its files already exist, their paths are returned without a capture. A failed capture
 * is a line with its log; a page the screens lack has no capture.
 */
export async function captureBaseline(
  render: DrawingRender,
  pages: string[],
): Promise<{ paths: string[]; failure: string | null }> {
  const names = expectedNames(render, pages);
  if (names.length === 0) return { paths: [], failure: null };
  const folder = join(imagesDir(render.config, render.key), 'plan', BASELINE_ROUND);
  if ((await Promise.all(names.map((name) => isFile(join(folder, name))))).every(Boolean)) {
    return { paths: names.map((name) => agentImagePath(`plan/${BASELINE_ROUND}/${name}`)), failure: null };
  }
  // The screens are read as the tree has them now, with the version they were read from.
  const read = await repositoryScreens(render.tree);
  const environment = read?.environment ?? render.environment;
  const result = await render.capture.capturePages({
    key: render.key,
    step: 'plan',
    round: BASELINE_ROUND,
    environment,
    tree: render.tree,
    pages: checkedPages(environment.screens, pages).map((page) => page.name),
    version: read?.version,
    named: render.named,
  });
  if (!result.ok) {
    return {
      paths: [],
      failure: `The page as it is now could not be captured, so no baseline is given. The log:\n${result.log}`,
    };
  }
  return { paths: result.images.map((image) => agentImagePath(imageRelativePath(render.key, image))), failure: null };
}
