import { atSize, type PageSize } from './page-size';
import { readWithin, type WaitBudget } from './wait-budget';

/**
 * The limit of one settled check as a whole: its answers, loading state, fonts and layout waits share it. A browser
 * test's call has less when its test's deadline is nearer (see startBudget); the capture's call has all of it.
 */
export const BUSY_LIMIT_MS = 15_000;

/** The limit a line names: the one the call's budget had, or the whole limit when there is no budget. */
export function limitSeconds(budget?: WaitBudget): string {
  return `${(budget?.limitMs ?? BUSY_LIMIT_MS) / 1000} s`;
}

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
 * limit, so the line always names a state that was checked; a page that does not answer that check within
 * READ_FLOOR_MS is named in the line.
 */
export async function waitWithinLimit(
  page: WaitingPage,
  script: () => boolean | Promise<boolean>,
  line: string,
  budget?: WaitBudget,
): Promise<string | null> {
  const timeout = budget ? budget.leftMs() : BUSY_LIMIT_MS;
  if (budget && timeout === 0) {
    const checked = await readWithin(budget, () => page.evaluate(script));
    if (!checked.answered) {
      return `${line}, and the page did not answer its last check within ${checked.waitedMs / 1000} s`;
    }
    return checked.value ? null : line;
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
    `the page still shows a loading state (an element with aria-busy="true") after ${limitSeconds(budget)}${atSize(size)}`,
    budget,
  );
}
