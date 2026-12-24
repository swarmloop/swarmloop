import type { EnvironmentConfig, ScreensConfig } from '../../../environment/image/manifest-types';
import { DEFAULT_DESIGN, DEFAULT_SIZES, screenSchemes } from '../../../environment/project/screens-schema';

/**
 * The pages the plan draws: the pages the brief checks, minus those that already have an approved look: a picture of the
 * run or of an epic above it, which a part takes as its look. `looks` are the approved looks of the run and of the epics above.
 */
export function pagesToDraw(checkPages: string[], looks: { page: string }[]): string[] {
  const pictured = new Set(looks.map((look) => look.page));
  return checkPages.filter((page) => !pictured.has(page));
}

/**
 * The lines that tell the plan agent how to draw the pages of the run: the design rules, each page to draw with its
 * sizes and schemes, the page as it is now, and how its drawings are kept. None for a project without screens.
 */
export function drawingPromptLines(input: {
  environment: EnvironmentConfig | undefined;
  pages: string[];
  baseline: { paths: string[]; failure: string | null };
}): string[] {
  const { environment, pages, baseline } = input;
  const screens = environment?.screens;
  if (!environment || !screens) return [];
  return [
    `The design rules of this project are in ${(environment.design ?? DEFAULT_DESIGN).rules}; the drawings follow them.`,
    ...pagesLines(screens, pages),
    ...baselineLines(baseline),
    'Each state the task builds (an open tab, list, menu, dialog, drawer) is drawn too, as a drawing with its state.',
    'A drawing is an HTML file of the run beside its renders, never a file of the repository; only its renders are pictures.',
    'The plan lists the fixture files of each page in the items that build it, so the fixture holds the data the picture shows.',
    'A canvas or WebGL scene keeps aria-busy="true" until its first frame is drawn, and then clears it.',
  ];
}

/** The line that tells the plan agent which pages the run checks, and that it adds none; none for a project without screens. */
export function checkedPageLines(environment: EnvironmentConfig | undefined, checkPages: string[]): string[] {
  if (!environment?.screens) return [];
  return [
    checkPages.length === 0
      ? 'This run checks no page: nothing is captured.'
      : `This run checks these pages: ${checkPages.join(', ')}. Do not add a page the brief did not ask for; a split task that changes one names it in its description as a page to check.`,
  ];
}

/**
 * The pages to draw with their sizes and schemes, or the line that none is drawn. A page the screens lack is drawn at
 * the default sizes, as a drawing of a screen with no page is.
 */
function pagesLines(screens: ScreensConfig, pages: string[]): string[] {
  if (pages.length === 0) return ['No page of this run is drawn.'];
  const schemes = screenSchemes(screens).join(', ');
  return [
    'Draw each of these pages, at each of its sizes in each of its schemes:',
    ...pages.map((name) => {
      const sizes = screens.pages.find((page) => page.name === name)?.sizes ?? DEFAULT_SIZES;
      return `- ${name}: sizes ${sizes.map((size) => `${size.width}x${size.height}`).join(', ')}; schemes ${schemes}`;
    }),
  ];
}

/** The page as it is now, in each size and scheme, to start from; or the line of the capture that failed. */
function baselineLines(baseline: { paths: string[]; failure: string | null }): string[] {
  if (baseline.failure !== null) return [baseline.failure];
  if (baseline.paths.length === 0) return [];
  return [
    `The page as it is now, in each size and scheme, to start the drawing from and change only what the brief asks: ${baseline.paths.join(', ')}`,
  ];
}
