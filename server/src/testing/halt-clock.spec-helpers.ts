/**
 * Aborts the halt, steps the fake clock ten seconds, and returns how `pending` ends: its resolution or its rejection reason.
 * A wait on a fake timer longer than ten seconds does not end in that step, so the test does not finish. Real file and
 * process I/O is not on the fake clock: it ends on its own, and this helper waits for it.
 */
export async function settleAfterHalt(
  halt: AbortController,
  reason: unknown,
  pending: Promise<unknown>,
): Promise<{ value: unknown }> {
  const ends = pending.catch((error: unknown) => error);
  halt.abort(reason);
  await jest.advanceTimersByTimeAsync(10_000);
  return { value: await ends };
}
