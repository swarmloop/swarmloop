import { mkdir, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import type { PlanDrawing, PlanResult } from '../../../agent-result/definitions/plan/plan';
import type { CheckAnswer } from '../../../agent-result/definitions/plan/research';
import type { AppConfig } from '../../../config/env/env';
import type { RunImageView } from '../../../contract/documents/run-files';
import type { EnvironmentConfig } from '../../../environment/image/manifest-types';
import { imagesDir } from '../../../history/files/run-paths';
import { drawingName } from '../../shared/screens/look-files';
import type { ScreenCapture } from '../../shared/screens/screen-capture';
import { freeOfLinks } from './worktree-path';

/** What a drawing render of the plan step is for: the run, the round it is shown under and the worktree it reads. */
export interface DrawingRender {
  capture: ScreenCapture;
  config: AppConfig;
  key: string;
  round: string;
  environment: EnvironmentConfig;
  /** The words that say which version of the screens the environment was read from. */
  version?: string;
  /** Host path of the worktree. */
  tree: string;
  /** The answers the brief names as right; the baseline's capture passes them on. */
  named?: CheckAnswer[];
}

/** A drawing the renderer drew, with the pictures it made of it. */
export interface DrawnPicture {
  drawing: PlanDrawing;
  images: RunImageView[];
}

/** The page and state of a drawing as one plain phrase, for a line an agent reads. */
function labelOf(drawing: PlanDrawing): string {
  return drawing.state ? `"${drawing.page}", state "${drawing.state}"` : `"${drawing.page}"`;
}

/**
 * The lines for each drawing whose page may not be drawn: a page the brief does not name as one to draw, one with an
 * approved picture of the run or of an epic above (`pagesToDraw` leaves those out), or one the result names in its own
 * `approvedLooks`. `pagesToDraw` holds the brief's pages even where the screens lack them, so a page the plan adds to
 * the screens is drawn too.
 */
export function drawingErrors(result: Pick<PlanResult, 'drawings' | 'approvedLooks'>, pagesToDraw: string[]): string[] {
  const named = new Set((result.approvedLooks ?? []).map((look) => look.page));
  const mayDraw = pagesToDraw.filter((page) => !named.has(page));
  const may = mayDraw.length > 0 ? mayDraw.join(', ') : 'none';
  return (result.drawings ?? [])
    .filter((drawing) => !mayDraw.includes(drawing.page))
    .map(
      (drawing) =>
        `drawings: the drawing of ${labelOf(drawing)} may not be drawn: its page has an approved picture or is not checked by the brief. The pages that may be drawn are: ${may}.`,
    );
}

/** The last drawing of each page and state, in the order of their last appearance: a later drawing replaces an earlier one. */
export function latestDrawings(drawings: PlanDrawing[]): PlanDrawing[] {
  const latest = new Map<string, PlanDrawing>();
  for (const drawing of drawings) {
    const key = `${drawing.page}\n${drawing.state ?? ''}`;
    latest.delete(key);
    latest.set(key, drawing);
  }
  return [...latest.values()];
}

/**
 * Writes each drawing's HTML to the run's images folder beside its renders, never to the worktree, and renders it.
 * A drawing that renders and fails is an error line with its log for the agent. An unreachable renderer throws, so
 * the step waits for it.
 */
export async function drawPictures(
  render: DrawingRender,
  drawings: PlanDrawing[],
): Promise<{ drawn: DrawnPicture[]; errors: string[] }> {
  const drawn: DrawnPicture[] = [];
  const errors: string[] = [];
  const folder = imagesDir(render.config, render.key);
  for (const drawing of drawings) {
    const name = drawingName(drawing.page, drawing.state);
    const file = `plan/${render.round}/${name}.html`;
    if (!(await freeOfLinks(folder, file))) {
      errors.push(`drawings: ${file} goes through a symbolic link. Draw the page as a plain file.`);
      continue;
    }
    const htmlFile = join(folder, file);
    await mkdir(dirname(htmlFile), { recursive: true });
    await writeFile(htmlFile, drawing.html);
    const result = await render.capture.renderDrawing({
      key: render.key,
      step: 'plan',
      round: render.round,
      environment: render.environment,
      tree: render.tree,
      page: drawing.page,
      name,
      htmlFile,
    });
    if (result.ok) {
      drawn.push({ drawing, images: result.images });
    } else {
      errors.push(
        `drawings: the drawing of ${labelOf(drawing)} failed to render. Fix the page. A scene still marked aria-busy="true" fails the render, so clear it once its first frame is drawn.\n${result.log}`,
      );
    }
  }
  return { drawn, errors };
}
