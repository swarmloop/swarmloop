import { usePathname, useSearchParams } from 'next/navigation';

interface ViewUrlChange {
  path?: string;
  words?: Record<string, string | null>;
}

interface ViewUrl {
  pathname: string;
  words: URLSearchParams;
  go: (change: ViewUrlChange) => void;
  replace: (change: ViewUrlChange) => void;
}

function targetOf(pathname: string, words: URLSearchParams, change: ViewUrlChange): string {
  const next = new URLSearchParams(words);
  for (const [word, value] of Object.entries(change.words ?? {})) {
    if (value === null) next.delete(word);
    else next.set(word, value);
  }
  const query = next.toString();
  return `${change.path ?? pathname}${query ? `?${query}` : ''}`;
}

/** Reads the view state from the URL and writes it as history entries. */
export function useViewUrl(): ViewUrl {
  const pathname = usePathname();
  const words = useSearchParams();

  function write(method: 'pushState' | 'replaceState', change: ViewUrlChange): void {
    const target = targetOf(pathname, words, change);
    if (target === `${pathname}${words.toString() ? `?${words.toString()}` : ''}`) return;
    window.history[method](null, '', target);
  }

  return {
    pathname,
    words,
    go: (change) => write('pushState', change),
    replace: (change) => write('replaceState', change),
  };
}
