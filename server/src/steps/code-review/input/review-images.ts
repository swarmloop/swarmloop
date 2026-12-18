import { briefFolderPath } from '../../../core/files/brief-folders';
import { readdir } from 'fs/promises';
import { join } from 'path';
import type { AppConfig } from '../../../config/env/env';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { repositoryScreens } from '../../../environment/screens/repository-screens';
import { attachmentsDir, imagesDir } from '../../../history/files/run-paths';
import type { OutsideRead } from '../../shared/requirement-reads/outside-reads';
import { designFiles } from '../../shared/screens/design-files';
import type { LookPage } from '../../shared/screens/look-judgement';

const IMAGES_PATH = briefFolderPath('images');
const ATTACHMENTS_PATH = briefFolderPath('attachments');
/** The paths the section sends the reviewer to, which its prompt allows reading. */
export const IMAGE_READS: OutsideRead[] = [
  { path: `${IMAGES_PATH}/`, what: 'the screenshots and reference images of the run' },
  { path: `${ATTACHMENTS_PATH}/`, what: 'the images attached to the task' },
];
const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i;
const REFERENCE_FILE = /(^|\/)(reference|mockup)-[^/]+\.png$/;

async function names(folder: string): Promise<string[]> {
  return readdir(folder, { recursive: true }).catch(() => [] as string[]);
}

/** The PNGs of the latest checks round: the highest numbered folder of `images/checks`. */
async function latestScreenshots(folder: string): Promise<string[]> {
  const rounds = (await names(join(folder, 'checks'))).filter((name) => /^\d+$/.test(name));
  const latest = rounds.sort((a, b) => Number(b) - Number(a))[0];
  if (latest === undefined) {
    return [];
  }
  const files = await names(join(folder, 'checks', latest));
  return files
    .filter((name) => name.endsWith('.png'))
    .sort()
    .map((name) => `${IMAGES_PATH}/checks/${latest}/${name}`);
}

/** The design rules path of the first repository that names screens, read through the one reader of them, or null. */
async function rulesPath(mounts: SandboxMount[]): Promise<string | null> {
  for (const mount of mounts) {
    const screens = await repositoryScreens(mount.hostPath);
    if (screens) {
      return designFiles(screens.environment).rules;
    }
  }
  return null;
}

/** The line that tells a reviewer how strictly a page with an approved picture is judged, by its place in the epic. */
function pictureRule(part: boolean): string {
  return `A page with approved pictures is judged strictly by each of them, the whole page and its pieces: every visible difference is a return, listed region by region. ${
    part
      ? 'You review a part of an epic: judge only the piece of the page your task builds, as your task names it.'
      : 'You review the run at the top: judge the whole page.'
  }`;
}

/** The pages judged by look: each screenshot of the latest round beside the mockup render of the same size and scheme, or the approved picture in its scheme. */
function lookLines(looks: LookPage[], screenshots: string[], part: boolean): string[] {
  if (looks.length === 0) {
    return [];
  }
  const pairs = looks.flatMap(({ page, renders, pictures }) =>
    renders.map(({ width, height, scheme, path }) => {
      const screenshot = screenshots.find((name) => name.endsWith(`/${page}-${width}x${height}-${scheme}.png`));
      const against = pictures ? 'the approved picture' : 'the mockup render';
      return `- ${page}, ${width}x${height}, ${scheme}: ${screenshot ?? 'no screenshot in the latest round'} against ${against} ${path}`;
    }),
  );
  const pictured = looks.some((look) => look.pictures);
  return [
    pictured
      ? 'These pages have an approved look: a mockup that this change drew, or a picture the person gave. Open each pair.'
      : 'These pages are built from a mockup that this change drew. Open each pair.',
    ...pairs,
    'Judge these by look as your skill says; every visible difference is a return; list for each page and size what differs, region by region, or that nothing does.',
    ...(pictured ? [pictureRule(part)] : []),
  ];
}

/**
 * What the requirements reviewer is shown of the screens: the screenshots of the latest checks round, the run's
 * reference images (plan references and mockups, image attachments) and the design rules path. Null when the round
 * has no screenshots, so a run without screens gets no section. Pages judged by look come with their mockup render or approved picture; `part` tells whether the run is a part of an epic.
 */
export async function reviewImages(
  config: AppConfig,
  key: string,
  mounts: SandboxMount[],
  looks: LookPage[] = [],
  part = false,
): Promise<{ heading: string; body: string } | null> {
  const folder = imagesDir(config, key);
  const screenshots = await latestScreenshots(folder);
  const rules = screenshots.length > 0 ? await rulesPath(mounts) : null;
  if (screenshots.length === 0 || rules === null) {
    return null;
  }
  const references = (await names(folder))
    .filter((name) => REFERENCE_FILE.test(name))
    .sort()
    .map((name) => `${IMAGES_PATH}/${name}`);
  const attached = (await names(attachmentsDir(config, key)))
    .filter((name) => IMAGE_FILE.test(name))
    .sort()
    .map((name) => `${ATTACHMENTS_PATH}/${name}`);
  const list = (title: string, paths: string[]): string[] =>
    paths.length > 0 ? [title, ...paths.map((path) => `- ${path}`)] : [];
  return {
    heading: 'Screens',
    body: [
      'Open each image and judge every requirement that describes a screen against it.',
      ...list('Screenshots of this change (latest checks round):', screenshots),
      ...list('Reference images of the run (plan references, mockups, attached images):', [...references, ...attached]),
      `The design rules of the project are in ${rules}.`,
      ...lookLines(looks, screenshots, part),
    ].join('\n'),
  };
}
