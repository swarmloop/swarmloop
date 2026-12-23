import { stat } from 'fs/promises';
import { join } from 'path';
import { screenSchemes } from '../../../environment/project/screens-schema';
import { imagesDir } from '../../../history/files/run-paths';
import { checkedPages } from '../../shared/screens/checked-pages';
import { pageScreenshotName } from '../../shared/screens/look-files';
import type { DrawingRender } from './draw';
import { agentImagePath, imageRelativePath } from './image-path';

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
 * capture runs once per round: when the round's files already exist, their paths are returned without a capture. A
 * failed capture is a line with its log; a page the screens lack has no capture.
 */
export async function captureBaseline(
  render: DrawingRender,
  pages: string[],
): Promise<{ paths: string[]; failure: string | null }> {
  const names = expectedNames(render, pages);
  if (names.length === 0) return { paths: [], failure: null };
  const round = join(imagesDir(render.config, render.key), 'plan', render.round);
  if ((await Promise.all(names.map((name) => isFile(join(round, name))))).every(Boolean)) {
    return { paths: names.map((name) => agentImagePath(`plan/${render.round}/${name}`)), failure: null };
  }
  const result = await render.capture.capturePages({
    key: render.key,
    step: 'plan',
    round: render.round,
    environment: render.environment,
    tree: render.tree,
    pages: checkedPages(render.environment.screens, pages).map((page) => page.name),
  });
  if (!result.ok) {
    return {
      paths: [],
      failure: `The page as it is now could not be captured, so no baseline is given. The log:\n${result.log}`,
    };
  }
  return { paths: result.images.map((image) => agentImagePath(imageRelativePath(render.key, image))), failure: null };
}
