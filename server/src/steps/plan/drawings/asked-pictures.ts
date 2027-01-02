import { askedPictures, type PlanChatLog } from '../../../contract/backlog/plan-chat';
import type { RunImageView } from '../../../contract/documents/run-files';
import { drawingName } from '../../shared/screens/look-files';
import type { DrawnPicture } from './draw';

/**
 * The drawings to put to the OK: what this visit drew, then every other drawing the plan's OK would approve whose
 * newest renders no ask has shown. The asks are read from the plan chat's log; a drawing with no render is never asked.
 */
export function drawingsToAsk(drawn: DrawnPicture[], approvable: DrawnPicture[], log: PlanChatLog): DrawnPicture[] {
  const shown = new Set(askedPictures(log).flatMap((files) => files.map((file) => file.path)));
  const named = new Set(drawn.map(({ drawing }) => drawingName(drawing.page, drawing.state)));
  const unshown = approvable.filter(
    ({ drawing, images }) =>
      !named.has(drawingName(drawing.page, drawing.state)) && !images.some((image) => shown.has(image.path)),
  );
  return [...drawn, ...unshown];
}

/**
 * The drawings the last ask showed, each with its newest renders among `approvable`: the drawings of the last list of
 * `askedPictures`, found by the pictures of `images` of kind `drawing` (a `Now` screenshot is no drawing). None when no ask was put.
 */
export function lastAskedDrawings(
  approvable: DrawnPicture[],
  images: RunImageView[],
  log: PlanChatLog,
): DrawnPicture[] {
  const last = askedPictures(log).at(-1);
  if (!last) return [];
  const paths = new Set(last.map((file) => file.path));
  const names = new Set(
    images.filter((image) => image.kind === 'drawing' && paths.has(image.path)).map((image) => image.screen),
  );
  return approvable.filter(({ drawing }) => names.has(drawingName(drawing.page, drawing.state)));
}
