import type { ColorScheme } from '../../../contract/documents/run-files';

/** The name of a page's screenshot of one size in one scheme: the file `captureScreens` writes in a checks round. */
export function pageScreenshotName(size: { page: string; width: number; height: number; scheme: ColorScheme }): string {
  return `${size.page}-${size.width}x${size.height}-${size.scheme}.png`;
}

/** The name of a state's screenshot the project's browser test saves in its check's artifacts folder. */
export function stateScreenshotName(look: {
  page: string;
  state: string;
  width: number;
  height: number;
  scheme: ColorScheme;
}): string {
  return `looks/${look.page}/${look.state}-${look.width}x${look.height}-${look.scheme}.png`;
}

/** The name of a drawing of a page, or of one of its states, in the plan's round. */
export function drawingName(page: string, state?: string): string {
  return state ? `${page}--${state}` : page;
}

/** The name of a drawn picture once it is an approved look of the run: a copy of its render in the run's attachments. */
export function drawnLookName(look: { name: string; width: number; height: number; scheme: ColorScheme }): string {
  return `drawn-${look.name}-${look.width}x${look.height}-${look.scheme}.png`;
}
