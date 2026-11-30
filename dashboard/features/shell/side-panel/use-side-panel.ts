import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

/** The one panel the dashboard can show beside the page. */
export type Panel =
  { kind: 'planner'; backlog: string | null; about: string | null } | { kind: 'brief'; runKey: string };

/** The backlog and the task the page on screen belongs to. */
interface PanelPage {
  backlog: string | null;
  task: string | null;
}

interface SidePanelApi {
  panel: Panel | null;
  /** Opens the planner; `backlog` and `about` default to the page's own. */
  openPlanner: (target?: { backlog?: string | null; about?: string | null }) => void;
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

/** The state of the panel: one panel at a time, opening one replaces the other. */
export function useSidePanelState(): SidePanelState {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [page, setPage] = useState<PanelPage>(NO_PAGE);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const openPlanner = useCallback(
    (target: { backlog?: string | null; about?: string | null } = {}) =>
      setPanel({
        kind: 'planner',
        backlog: target.backlog !== undefined ? target.backlog : page.backlog,
        about: target.about !== undefined ? target.about : page.task,
      }),
    [page],
  );
  const openBrief = useCallback((runKey: string) => setPanel({ kind: 'brief', runKey }), []);
  const close = useCallback(() => setPanel(null), []);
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
