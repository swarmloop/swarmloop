import { useMemo, useSyncExternalStore } from 'react';

// A stateful stand-in for next/navigation over window.location. The hooks
// re-render on popstate and on every pushState and replaceState, as Next does.
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
  };
}

const originalReplaceState = window.history.replaceState.bind(window.history);

function wrapped(name: 'pushState' | 'replaceState'): void {
  const original = window.history[name].bind(window.history);
  window.history[name] = (...args: Parameters<History['pushState']>) => {
    original(...args);
    notify();
  };
}

const marker = '__fakeNavigationWrapped';
const history = window.history as History & Record<string, unknown>;
if (!history[marker]) {
  history[marker] = true;
  wrapped('pushState');
  wrapped('replaceState');
}

// Where the page is scrolled to. Next scrolls to the top on a push or replace unless it is told { scroll: false }.
let scrollTop = 0;

/** Scrolls the page down, as a person does before picking a run. */
export function scrollPageDown(): void {
  scrollTop = 400;
}

export function pageScroll(): number {
  return scrollTop;
}

export function resetNavigation(): void {
  scrollTop = 0;
  originalReplaceState(null, '', '/');
  notify();
}

export function usePathname(): string {
  return useSyncExternalStore(
    subscribe,
    () => window.location.pathname,
    () => '/',
  );
}

export function useSearchParams(): URLSearchParams {
  const search = useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => '',
  );
  return useMemo(() => new URLSearchParams(search), [search]);
}

function scrolledBy(options?: { scroll?: boolean }): void {
  if (options?.scroll !== false) {
    scrollTop = 0;
  }
}

const router = {
  push: (href: string, options?: { scroll?: boolean }) => {
    scrolledBy(options);
    window.history.pushState(null, '', href);
  },
  replace: (href: string, options?: { scroll?: boolean }) => {
    scrolledBy(options);
    window.history.replaceState(null, '', href);
  },
  back: () => window.history.back(),
  forward: () => window.history.forward(),
};

export function useRouter(): typeof router {
  return router;
}
