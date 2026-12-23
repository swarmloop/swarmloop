import { atSize, type PageSize } from './page-size';
import type { WaitBudget } from './wait-budget';

/**
 * The limit of one settled check as a whole: its answers, loading state, fonts and layout waits share it. It is chosen
 * so that a navigation of up to 13 s plus this limit reports inside a 30 s test limit.
 */
export const BUSY_LIMIT_MS = 15_000;

/** The part of a page the settled rule waits on: a condition in the page, polled until it holds or the limit runs out. */
export interface WaitingPage {
  waitForFunction(
    script: () => boolean | Promise<boolean>,
    arg: undefined,
    options: { timeout: number },
  ): Promise<unknown>;
  /** Runs `script` in the page once and gives its result. */
  evaluate<R>(script: () => R | Promise<R>): Promise<R>;
}

/** True when the page shows no element marked aria-busy="true", that is, nothing it loads is still pending. Runs in the page. */
export function nothingBusy(): boolean {
  return document.querySelector('[aria-busy="true"]') === null;
}

/**
 * Waits in the page until `script` holds, within what the budget leaves (the whole limit when there is no budget). Gives
 * `line` when the wait runs out, so a page that is still changing is never kept as a picture; any other error is the
 * browser's own and is thrown. A spent budget asks the page once instead of waiting, as a timeout of 0 would mean no
 * limit, so the line always names a state that was checked.
 */
export async function waitWithinLimit(
  page: WaitingPage,
  script: () => boolean | Promise<boolean>,
  line: string,
  budget?: WaitBudget,
): Promise<string | null> {
  const timeout = budget ? budget.leftMs() : BUSY_LIMIT_MS;
  if (timeout === 0) {
    return (await page.evaluate(script)) ? null : line;
  }
  try {
    await page.waitForFunction(script, undefined, { timeout });
    return null;
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      return line;
    }
    throw error;
  }
}

/** The loading line when an element of the page is still marked aria-busy after the limit, or null. */
export function loadingFailure(page: WaitingPage, size?: PageSize, budget?: WaitBudget): Promise<string | null> {
  return waitWithinLimit(
    page,
    nothingBusy,
    `the page still shows a loading state (an element with aria-busy="true") after ${BUSY_LIMIT_MS / 1000} s${atSize(size)}`,
    budget,
  );
}
