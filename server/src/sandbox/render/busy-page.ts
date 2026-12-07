/** How long an opened page may keep showing a loading state before the render fails. */
const BUSY_LIMIT_MS = 15_000;

/** The part of a page the busy rule needs: waiting for a condition in the page. */
export interface BusyPage {
  waitForFunction(script: () => boolean, arg: undefined, options: { timeout: number }): Promise<unknown>;
}

/** True when the page shows no element marked aria-busy="true", that is, nothing it loads is still pending. Runs in the page. */
function nothingBusy(): boolean {
  return document.querySelector('[aria-busy="true"]') === null;
}

/**
 * Waits until the opened page shows no element marked aria-busy="true", that is, until the data it loads has arrived.
 * Gives the failure line when one is still there after the limit, so a page that is still loading is never kept as a
 * picture.
 */
export async function loadingFailure(page: BusyPage, size: { width: number; height: number }): Promise<string | null> {
  try {
    await page.waitForFunction(nothingBusy, undefined, { timeout: BUSY_LIMIT_MS });
    return null;
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      return `the page still shows a loading state (an element with aria-busy="true") after ${BUSY_LIMIT_MS / 1000} s at ${size.width}x${size.height}`;
    }
    throw error;
  }
}
