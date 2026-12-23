import type { AppConfig } from '../../config/env/env';
import type { RunImageKind } from '../../contract/documents/run-files';
import { listRunImages } from '../../history/files/run-image-list';

const SECTION_START = '<!-- swarmloop:screens -->';
const SECTION_END = '<!-- /swarmloop:screens -->';
const SECTION = new RegExp(`\\n*${SECTION_START}[\\s\\S]*?${SECTION_END}\\n*`);
const KINDS: Record<RunImageKind, string> = {
  reference: 'Reference image',
  mockup: 'Mockup',
  drawing: 'Drawing',
  screenshot: 'Screenshot',
};

/**
 * The short "Screens" section of a merge request: a link to each picture of the run, in plain words. Between its own
 * markers, so a rebuilt body replaces it. Empty when the run has no pictures.
 */
export async function screensSection(config: AppConfig, key: string): Promise<string> {
  const images = await listRunImages(config, key);
  if (images.length === 0) {
    return '';
  }
  const base = `${config.env.SWARMLOOP_PUBLIC_URL.replace(/\/$/, '')}/swarmloop-api`;
  const lines = images.map(
    (image) =>
      `- [${KINDS[image.kind]} of ${image.screen}, ${image.width} × ${image.height}, ${image.scheme} (${image.step}, round ${image.round})](${base}${image.path})`,
  );
  return [SECTION_START, '## Screens', '', 'Pictures of this change, from the run:', ...lines, SECTION_END].join('\n');
}

/** The body without its Screens section, as it was before the section was added. */
export function withoutScreens(body: string): string {
  return SECTION.test(body) ? body.replace(SECTION, '\n\n').trimEnd() : body;
}

/** The body with the section as its last lines; no section leaves the body as it is. */
export function withScreens(body: string, section: string): string {
  return section ? `${body.trimEnd()}\n\n${section}` : body;
}
