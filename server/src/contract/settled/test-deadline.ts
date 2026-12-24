/**
 * The deadline of the test that owns each page, as a function so that a test's own change of its timeout is followed. The
 * key is structural, so no browser library is imported here.
 */
const deadlines = new WeakMap<object, () => number>();

/** Tells the settled rule when the test that owns the page gives up: a `performance.now` time, Infinity for none. */
export function handTestDeadline(page: object, endsAt: () => number): void {
  deadlines.set(page, endsAt);
}

/** The deadline a test handed for the page, or undefined for a page that has no test (the capture's). */
export function testDeadlineOf(page: object): (() => number) | undefined {
  return deadlines.get(page);
}
