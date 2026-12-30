'use client';

import { useEffect } from 'react';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import type { RunSummary } from '@contract/api';
import type { BacklogFigures, BacklogFiguresView } from '@contract/backlog/figures';
import { backlogPath } from '../../lib/endpoints/backlog-path';
import { useViewUrl } from '../../lib/view-url';
import { useBacklogFigures } from './use-backlog-figures';
import { usePageState, type PanelPage } from './side-panel/use-side-panel';
import { useActiveList } from './use-live-bridge';

const IN = 'in';
const PLANNER = 'planner';
const BACKLOG = 'backlog';
const BACKLOGS = 'backlogs';
const RUNS = '/runs';
const REMEMBERED = 'selected-backlog';

interface SelectedBacklog {
  /** The selected backlog's name; null when there is no backlog. */
  name: string | null;
  backlogs: BacklogFigures[];
  select: (name: string) => void;
}

function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The run a path names on /runs/<key> and its pages; null on any other path. */
function runKeyInPath(pathname: string): string | null {
  const part = /^\/runs\/([^/]+)/.exec(pathname)?.[1];
  return part === undefined ? null : decodePart(part);
}

/** The backlog a path names on /backlogs/<name>; null on any other path. */
export function backlogInPath(pathname: string): string | null {
  const [page, name] = pathname.split('/').filter((part) => part !== '');
  return page === BACKLOGS && name !== undefined ? decodePart(name) : null;
}

/** The first backlog with an active milestone, else the first; null with none. */
export function defaultBacklog(backlogs: BacklogFigures[]): string | null {
  const active = backlogs.find((entry) => entry.scope.activeMilestone !== null);
  return (active ?? backlogs[0])?.backlog ?? null;
}

function isListed(name: string | null | undefined, backlogs: BacklogFigures[]): boolean {
  return name !== null && name !== undefined && backlogs.some((entry) => entry.backlog === name);
}

/**
 * The backlog of the run with this key in a list of rows: its own row's, or for a part (a row with a parent) the parent
 * row's, since a part's row carries none; null when the list holds no such row or none of them has one.
 */
export function runBacklog(key: string, rows: RunSummary[]): string | null {
  const row = rows.find((run) => run.key === key);
  const parent = row?.parentKey ? rows.find((run) => run.key === row.parentKey) : undefined;
  return row?.backlog?.name ?? parent?.backlog?.name ?? null;
}

/** A name a page holds counts while the list is not loaded or lists it; otherwise it counts for nothing. */
function pageName(name: string | null, figures: BacklogFiguresView | null): string | null {
  return name !== null && (figures === null || isListed(name, figures.backlogs)) ? name : null;
}

/** The backlog a run's page answers for: the report's own while it is this run's; no report of this run gives null. */
function runName(
  key: string,
  page: PanelPage,
  figures: BacklogFiguresView | null,
  remembered: string | null,
  activeRow: string | null,
): string | null {
  // A page that has not reported this run yet (the one before a link is followed) shows the run's backlog from the active list.
  if (page.run !== key) return pageName(activeRow, figures);
  const own = pageName(page.backlog, figures);
  if (!page.loaded) return own;
  return own ?? listedOr(remembered, figures);
}

/** The name when the list holds it, else the default: the remembered name counts only while it is listed. */
function listedOr(name: string | null, figures: BacklogFiguresView | null): string | null {
  const backlogs = figures?.backlogs ?? [];
  return isListed(name, backlogs) ? name : defaultBacklog(backlogs);
}

/**
 * The name of a page that is not a run's: a backlog page's own name, else on /runs the `backlog` filter, then the
 * `in` word, then the remembered name, each when the list holds it; the default otherwise.
 */
function pageOrWordName(
  pathname: string,
  words: URLSearchParams,
  figures: BacklogFiguresView | null,
  remembered: string | null,
): string | null {
  const backlogs = figures?.backlogs ?? [];
  const pathName = backlogInPath(pathname);
  if (pathName !== null) return pageName(pathName, figures) ?? defaultBacklog(backlogs);
  const word = [pathname === RUNS ? words.get(BACKLOG) : null, words.get(IN), remembered].find((name) =>
    isListed(name, backlogs),
  );
  return word ?? defaultBacklog(backlogs);
}

/** The backlog selected before in this tab; null when the browser keeps nothing. */
function readRemembered(): string | null {
  try {
    return window.sessionStorage.getItem(REMEMBERED);
  } catch {
    return null;
  }
}

/** Remembers the selected backlog for this tab; a browser that keeps nothing forgets it and the default answers. */
function writeRemembered(name: string): void {
  try {
    window.sessionStorage.setItem(REMEMBERED, name);
  } catch {
    // A browser that keeps nothing forgets the backlog selected before; the default answers then.
  }
}

/** A run's page picks another backlog by the Overview, which the run does not belong to; the same name does nothing. */
function pickOnRun(
  picked: string,
  selected: string | null,
  words: URLSearchParams,
  router: { push: (href: Route) => void },
): void {
  if (picked === selected) return;
  const query = new URLSearchParams({ [IN]: picked });
  const planner = words.get(PLANNER);
  if (planner !== null) query.set(PLANNER, planner);
  router.push(`/?${query.toString()}` as Route);
}

/**
 * A backlog page moves to the picked backlog's page, with the `milestone` word taken out, since a milestone of one backlog
 * is not one of another; /runs with a filter sets the filter too; elsewhere the `in` word.
 */
function pickElsewhere(
  picked: string,
  pathname: string,
  words: URLSearchParams,
  go: ReturnType<typeof useViewUrl>['go'],
): void {
  const onBacklogPage = pathname === `/${BACKLOGS}` || pathname.startsWith(`/${BACKLOGS}/`);
  if (onBacklogPage) go({ path: backlogPath(picked), words: { milestone: null } });
  else if (pathname === RUNS && words.get(BACKLOG)) {
    go({ words: { [BACKLOG]: picked, [IN]: picked, from: null, milestone: null } });
  } else go({ words: { [IN]: picked, milestone: null } });
}

/**
 * The one place that decides the selected backlog. A run's page answers from its own report once the report is that
 * run's; before, from the run's backlog in the active list. Elsewhere: a backlog page's name, on /runs the `backlog`
 * filter, the `in` word, the backlog selected before in this tab, then the default. The browser's store is read only
 * once the figures are loaded, and written when a name is selected.
 */
export function useSelectedBacklog(): SelectedBacklog {
  const { figures } = useBacklogFigures();
  const { pathname, words, go } = useViewUrl();
  const page = usePageState();
  const activeRows = useActiveList().runs;
  const router = useRouter();
  const backlogs = figures?.backlogs ?? [];
  const remembered = figures === null ? null : readRemembered();
  const runKey = runKeyInPath(pathname);
  const name =
    runKey === null
      ? pageOrWordName(pathname, words, figures, remembered)
      : runName(runKey, page, figures, remembered, runBacklog(runKey, activeRows));
  useEffect(() => {
    if (figures !== null && name !== null) writeRemembered(name);
  }, [figures, name]);
  return {
    name,
    backlogs,
    select: (picked) => {
      if (runKey === null) pickElsewhere(picked, pathname, words, go);
      else pickOnRun(picked, name, words, router);
    },
  };
}

/** A path with the selected backlog's `in` word; a path alone when no backlog is selected. */
export function backlogHref(path: string, name: string | null): Route {
  const query = name === null ? '' : `?${new URLSearchParams({ [IN]: name }).toString()}`;
  return `${path}${query}` as Route;
}
