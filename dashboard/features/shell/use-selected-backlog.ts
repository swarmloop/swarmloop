'use client';

import type { Route } from 'next';
import type { BacklogFigures, BacklogFiguresView } from '@contract/backlog/figures';
import { backlogPath } from '../../lib/endpoints/backlog-path';
import { useViewUrl } from '../../lib/view-url';
import { useBacklogFigures } from './use-backlog-figures';

const IN = 'in';
const BACKLOGS = 'backlogs';

interface SelectedBacklog {
  /** The selected backlog's name; null when there is no backlog. */
  name: string | null;
  backlogs: BacklogFigures[];
  select: (name: string) => void;
}

/** The backlog a path names on `/backlogs/<name>`; null on any other path. */
function nameInPath(pathname: string): string | null {
  const [page, name] = pathname.split('/').filter((part) => part !== '');
  if (page !== BACKLOGS || name === undefined) return null;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** The first backlog with an active milestone, else the first; null with none. */
export function defaultBacklog(backlogs: BacklogFigures[]): string | null {
  const active = backlogs.find((entry) => entry.scope.activeMilestone !== null);
  return (active ?? backlogs[0])?.backlog ?? null;
}

/**
 * The name in the path counts while the list is not loaded or lists it, else the default; with no name in the path,
 * the `in` word counts when it names a listed backlog, else the default.
 */
function selectedName(pathName: string | null, word: string | null, figures: BacklogFiguresView | null): string | null {
  const backlogs = figures?.backlogs ?? [];
  const listed = (name: string | null): boolean => backlogs.some((entry) => entry.backlog === name);
  if (pathName !== null) return figures === null || listed(pathName) ? pathName : defaultBacklog(backlogs);
  return listed(word) ? word : defaultBacklog(backlogs);
}

/** The path (or the `in` word), then the default: the first backlog with an active milestone, else the first. */
export function useSelectedBacklog(): SelectedBacklog {
  const { figures } = useBacklogFigures();
  const { pathname, words, go } = useViewUrl();
  const backlogs = figures?.backlogs ?? [];
  const name = selectedName(nameInPath(pathname), words.get(IN), figures);
  const onBacklogPage = pathname === `/${BACKLOGS}` || pathname.startsWith(`/${BACKLOGS}/`);
  return {
    name,
    backlogs,
    select: (picked) =>
      onBacklogPage ? go({ path: backlogPath(picked) }) : go({ words: { [IN]: picked, milestone: null } }),
  };
}

/** A path with the selected backlog's `in` word; a path alone when no backlog is selected. */
export function backlogHref(path: string, name: string | null): Route {
  const query = name === null ? '' : `?${new URLSearchParams({ [IN]: name }).toString()}`;
  return `${path}${query}` as Route;
}
