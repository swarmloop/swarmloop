import { answerFailures, type AnswerPage } from './answers';
import { loadingFailure, type WaitingPage } from './busy-marks';
import { fontFailure, type FontPage } from './font-faces';
import { layoutFailure } from './landmark-boxes';
import type { PageSize } from './page-size';

/**
 * The part of a browser page the settled rule needs: its responses, its waits in the page and its fonts. The type is
 * structural, so no browser library is imported here.
 */
export type SettledPage = AnswerPage & WaitingPage & FontPage;

interface PageCheck {
  size?: PageSize;
  /**
   * False for a drawing, an HTML file of the project: its loading state and its fonts are judged, not its answers or
   * its layout. True for an app page, the default.
   */
  app?: boolean;
}

/**
 * The one settled-page rule: the first reason the page is not settled, as its line, or null. An app page is judged by
 * its answers, its loading state, its fonts and its layout, in that order; a drawing by its loading state and its
 * fonts. The later checks do not run after a failure.
 */
export async function pageFailure(page: SettledPage, check: PageCheck = {}): Promise<string | null> {
  const { size, app = true } = check;
  if (!app) {
    const loading = await loadingFailure(page, size);
    if (loading !== null) {
      return loading;
    }
    return fontFailure(page, size);
  }
  const answers = await answerFailures(page);
  if (answers.length > 0) {
    return answers.join('\n');
  }
  const loading = await loadingFailure(page, size);
  if (loading !== null) {
    return loading;
  }
  const fonts = await fontFailure(page, size);
  if (fonts !== null) {
    return fonts;
  }
  return layoutFailure(page, size);
}

/** Throws with the reason when the page is not settled. The browser tests call it after each navigation and action. */
export async function settledPage(page: SettledPage): Promise<void> {
  const failure = await pageFailure(page);
  if (failure !== null) {
    throw new Error(failure);
  }
}
