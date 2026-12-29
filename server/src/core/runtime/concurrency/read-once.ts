/** A read that is sent at most once: its first call starts it, and every later call gets the same records. */
export function readOnce<T>(read: () => Promise<T>): () => Promise<T> {
  let value: Promise<T> | null = null;
  return () => (value ??= read());
}
