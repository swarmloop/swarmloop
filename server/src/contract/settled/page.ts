import { answerFailures, missingAnswers, type AnswerPage } from './answers';
import { BUSY_LIMIT_MS, loadingFailure, type WaitingPage } from './busy-marks';
import { fontFailure } from './font-faces';
import { layoutFailure } from './landmark-boxes';
import type { PageSize } from './page-size';
import { testDeadlineOf } from './test-deadline';
import { startBudget } from './wait-budget';

/**
 * The part of a browser page the settled rule needs: its responses, its waits in the page and its fonts. The type is
 * structural, so no browser library is imported here.
 */
export type SettledPage = AnswerPage & WaitingPage;

interface PageCheck {
  size?: PageSize;
  /**
   * False for a drawing, an HTML file of the project: its loading state and its fonts are judged, not its answers or
   * its layout. True for an app page, the default.
   */
  app?: boolean;
  /** The `performance.now` time of the test's deadline, when a test owns the page; the capture has none. */
  endsAt?: number;
}

/**
 * The one settled-page rule: the first reason the page is not settled, as its line, or null. An app page is judged by
 * its answers, its loading state, its fonts and its layout, in that order, and last by the stated answers that never
 * came (judged after the layout check, so a request made late is not missing); a drawing by its loading state and its
 * fonts. The later checks do not run after a failure. The waits of one call share one budget of BUSY_LIMIT_MS, cut to the
 * test's deadline less a margin when the page has one, so the call reports within it whichever waits are slow.
 */
export async function pageFailure(page: SettledPage, check: PageCheck = {}): Promise<string | null> {
  const { size, app = true, endsAt } = check;
  const budget = startBudget(BUSY_LIMIT_MS, { endsAt });
  if (!app) {
    const loading = await loadingFailure(page, size, budget);
    if (loading !== null) {
      return loading;
    }
    return fontFailure(page, size, budget);
  }
  const answers = await answerFailures(page, budget);
  if (answers.length > 0) {
    return answers.join('\n');
  }
  const loading = await loadingFailure(page, size, budget);
  if (loading !== null) {
    return loading;
  }
  const fonts = await fontFailure(page, size, budget);
  if (fonts !== null) {
    return fonts;
  }
  const layout = await layoutFailure(page, size, budget);
  if (layout !== null) {
    return layout;
  }
  const missing = await missingAnswers(page, budget);
  return missing.length > 0 ? missing.join('\n') : null;
}

/** Throws with the reason when the page is not settled. The browser tests call it after each navigation and action. */
export async function settledPage(page: SettledPage): Promise<void> {
  const failure = await pageFailure(page, { endsAt: testDeadlineOf(page)?.() });
  if (failure !== null) {
    throw new Error(failure);
  }
}
