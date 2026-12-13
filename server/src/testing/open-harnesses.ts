/** What a test opens and has to close: a harness that holds an application and the folders it wrote. */
interface Closable {
  close(): Promise<void>;
}

let creations: Promise<Closable>[] = [];

/** Records the creation of a harness, so the owner closes it after the test, whether or not the test body saw it. */
export function openHarness<T extends Closable>(creation: Promise<T>): Promise<T> {
  creations.push(creation);
  return creation;
}

/**
 * Closes every harness a test opened, once each, after the creation of a slow one ended. A creation that failed made no
 * harness, so there is nothing to close for it. A close that fails does not keep the others open; the first error is
 * thrown after all of them were closed.
 */
export async function closeOpenHarnesses(): Promise<void> {
  const opened = creations;
  creations = [];
  const created = await Promise.allSettled(opened);
  const closed = await Promise.allSettled(
    created.flatMap((outcome) => (outcome.status === 'fulfilled' ? [outcome.value.close()] : [])),
  );
  const failed = closed.find((outcome) => outcome.status === 'rejected');
  if (failed) throw failed.reason;
}

afterEach(closeOpenHarnesses);
