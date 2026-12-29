import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useViewUrl } from '../../../lib/view-url';
import { panelOf, panelWords, type Panel } from './panel-url';

/**
 * The backlog, the task and the run the page on screen belongs to. `loaded` is false while a run's figures are not
 * loaded yet, so the page's backlog is the one its list row holds.
 */
export interface PanelPage {
  backlog: string | null;
  task: string | null;
  run: string | null;
  loaded: boolean;
}

interface SidePanelApi {
  panel: Panel | null;
  /** Opens the planner on the selected backlog; `about` defaults to the page's own task. */
  openPlanner: (target?: { about?: string | null }, options?: { replace?: boolean }) => void;
  close: () => void;
}

interface SidePanelState extends SidePanelApi {
  page: PanelPage;
  setPage: (page: PanelPage) => void;
  /** The element the open panel's content is drawn into. */
  container: HTMLElement | null;
  setContainer: (element: HTMLElement | null) => void;
}

const NO_PAGE: PanelPage = { backlog: null, task: null, run: null, loaded: true };

export const SidePanelContext = createContext<SidePanelState | null>(null);

/**
 * Keeps the open panel across a page change by a link: when the new URL names no panel, the last panel's
 * words are written over the new entry. Back and Forward (popstate) show each URL as it was.
 */
function useCarriedPanel(panel: Panel | null): void {
  const view = useViewUrl();
  const latest = useRef(view);
  latest.current = view;
  const last = useRef<Panel | null>(null);
  const lastPath = useRef<string | null>(null);
  const popped = useRef(false);
  useEffect(() => {
    const onPop = (): void => {
      popped.current = true;
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const { pathname } = view;
  const query = view.words.toString();
  useEffect(() => {
    const changed = lastPath.current !== null && lastPath.current !== pathname;
    lastPath.current = pathname;
    const carry = changed && !popped.current && panel === null && last.current !== null;
    popped.current = false;
    if (carry) {
      latest.current.replace({ words: panelWords(last.current) });
    } else {
      last.current = panel;
    }
  }, [pathname, query, panel]);
}

/** The state of the panel: it lives in the URL, one panel at a time, opening one replaces the other. */
export function useSidePanelState(): SidePanelState {
  const { words, go, replace } = useViewUrl();
  const panel = useMemo(() => panelOf(words), [words]);
  const [page, setPage] = useState<PanelPage>(NO_PAGE);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  useCarriedPanel(panel);
  const openPlanner = useCallback(
    (target: { about?: string | null } = {}, options: { replace?: boolean } = {}) => {
      const about = target.about !== undefined ? target.about : page.task;
      const change = { words: panelWords({ kind: 'planner', about }) };
      if (options.replace === true) replace(change);
      else go(change);
    },
    [page, go, replace],
  );
  const close = useCallback(() => go({ words: panelWords(null) }), [go]);
  return useMemo(
    () => ({ panel, openPlanner, close, page, setPage, container, setContainer }),
    [panel, openPlanner, close, page, container],
  );
}

function useProvided(): SidePanelState {
  const state = useContext(SidePanelContext);
  if (state === null) {
    throw new Error('The side panel is used outside its provider.');
  }
  return state;
}

/** The page on screen as it reported itself; the empty state when no provider holds one. */
export function usePageState(): PanelPage {
  return useContext(SidePanelContext)?.page ?? NO_PAGE;
}

/** The panel and its openers, with the task of the page on screen, which a task chip of another backlog is checked against. */
export function useSidePanel(): SidePanelApi & { task: string | null } {
  const { panel, openPlanner, close, page } = useProvided();
  return { panel, task: page.task, openPlanner, close };
}

/** The element the open panel draws into, for the host and the slot. */
export function usePanelContainer(): {
  container: HTMLElement | null;
  setContainer: (element: HTMLElement | null) => void;
} {
  const { container, setContainer } = useProvided();
  return { container, setContainer };
}

/** Says which backlog, task and run the page belongs to, while it is on screen; a run's page also says whether its figures are loaded. */
export function usePanelPage({
  backlog,
  task,
  run = null,
  loaded = true,
}: {
  backlog: string | null;
  task: string | null;
  run?: string | null;
  loaded?: boolean;
}): void {
  const { setPage } = useProvided();
  useEffect(() => {
    setPage({ backlog, task, run, loaded });
    return () => setPage(NO_PAGE);
  }, [backlog, task, run, loaded, setPage]);
}
