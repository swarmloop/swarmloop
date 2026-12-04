import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useViewUrl } from '../../../lib/view-url';
import { panelOf, panelWords, type Panel } from './panel-url';

/** The backlog and the task the page on screen belongs to. */
interface PanelPage {
  backlog: string | null;
  task: string | null;
}

interface SidePanelApi {
  panel: Panel | null;
  /** Opens the planner; `backlog` and `about` default to the page's own. */
  openPlanner: (target?: { backlog?: string | null; about?: string | null }, options?: { replace?: boolean }) => void;
  openBrief: (runKey: string) => void;
  close: () => void;
}

interface SidePanelState extends SidePanelApi {
  setPage: (page: PanelPage) => void;
  /** The element the open panel's content is drawn into. */
  container: HTMLElement | null;
  setContainer: (element: HTMLElement | null) => void;
}

const NO_PAGE: PanelPage = { backlog: null, task: null };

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
    (target: { backlog?: string | null; about?: string | null } = {}, options: { replace?: boolean } = {}) => {
      const backlog = target.backlog !== undefined ? target.backlog : page.backlog;
      const about = target.about !== undefined ? target.about : page.task;
      const change = { words: panelWords({ kind: 'planner', backlog, about }) };
      if (options.replace === true) replace(change);
      else go(change);
    },
    [page, go, replace],
  );
  const openBrief = useCallback((runKey: string) => go({ words: panelWords({ kind: 'brief', runKey }) }), [go]);
  const close = useCallback(() => go({ words: panelWords(null) }), [go]);
  return useMemo(
    () => ({ panel, openPlanner, openBrief, close, setPage, container, setContainer }),
    [panel, openPlanner, openBrief, close, container],
  );
}

function useProvided(): SidePanelState {
  const state = useContext(SidePanelContext);
  if (state === null) {
    throw new Error('The side panel is used outside its provider.');
  }
  return state;
}

export function useSidePanel(): SidePanelApi {
  const { panel, openPlanner, openBrief, close } = useProvided();
  return { panel, openPlanner, openBrief, close };
}

/** The element the open panel draws into, for the host and the slot. */
export function usePanelContainer(): {
  container: HTMLElement | null;
  setContainer: (element: HTMLElement | null) => void;
} {
  const { container, setContainer } = useProvided();
  return { container, setContainer };
}

/** Says which backlog and task the page belongs to, while it is on screen. */
export function usePanelPage({ backlog, task }: { backlog: string | null; task: string | null }): void {
  const { setPage } = useProvided();
  useEffect(() => {
    setPage({ backlog, task });
    return () => setPage(NO_PAGE);
  }, [backlog, task, setPage]);
}
