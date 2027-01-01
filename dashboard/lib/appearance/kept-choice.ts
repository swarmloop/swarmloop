import { useCallback, useSyncExternalStore } from 'react';

/** The choice of the page's listeners: every hook on the page that keeps a choice is told of a write, and reads its own key. */
const listeners = new Set<() => void>();

/** The values the browser refused to keep, by key: each still applies to the open page until a write of its key succeeds. */
const refused = new Map<string, string>();

function read(key: string): string | null {
  const held = refused.get(key);
  if (held !== undefined) return held;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
    refused.delete(key);
  } catch {
    refused.set(key, value);
  }
  listeners.forEach((notify) => notify());
}

/** Another tab's write reaches this page through the storage event; the same page's write through `listeners`. */
function subscribe(key: string, notify: () => void): () => void {
  const onStorage = (event: StorageEvent): void => {
    if (event.key === key || event.key === null) notify();
  };
  listeners.add(notify);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(notify);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * A choice the browser keeps under `key`, followed across the page and other tabs: the stored string, or null when
 * nothing is kept or the browser refuses to read it. The setter writes it; a refused write holds for the open page.
 */
export function useKeptChoice(key: string): [string | null, (value: string) => void] {
  const value = useSyncExternalStore(
    useCallback((notify: () => void) => subscribe(key, notify), [key]),
    () => read(key),
    () => null,
  );
  const set = useCallback((next: string) => write(key, next), [key]);
  return [value, set];
}
