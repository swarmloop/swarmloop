import { atSize, type PageSize } from './page-size';

/** How long an opened page may keep a loading state, or keep its layout moving, before the render fails. */
export const BUSY_LIMIT_MS = 15_000;

/** The part of a page the settled rule waits on: a condition in the page, polled until it holds or the limit runs out. */
export interface WaitingPage {
  waitForFunction(
    script: () => boolean | Promise<boolean>,
    arg: undefined,
    options: { timeout: number },
  ): Promise<unknown>;
}

/** True when the page shows no element marked aria-busy="true", that is, nothing it loads is still pending. Runs in the page. */
export function nothingBusy(): boolean {
  return document.querySelector('[aria-busy="true"]') === null;
}

/**
 * Waits in the page until `script` holds, within the limit. Gives `line` when the wait runs out, so a page that is still
 * changing is never kept as a picture; any other error is the browser's own and is thrown.
 */
export async function waitWithinLimit(
  page: WaitingPage,
  script: () => boolean | Promise<boolean>,
  line: string,
): Promise<string | null> {
  try {
    await page.waitForFunction(script, undefined, { timeout: BUSY_LIMIT_MS });
    return null;
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      return line;
    }
    throw error;
  }
}

/** The loading line when an element of the page is still marked aria-busy after the limit, or null. */
export function loadingFailure(page: WaitingPage, size?: PageSize): Promise<string | null> {
  return waitWithinLimit(
    page,
    nothingBusy,
    `the page still shows a loading state (an element with aria-busy="true") after ${BUSY_LIMIT_MS / 1000} s${atSize(size)}`,
  );
}
