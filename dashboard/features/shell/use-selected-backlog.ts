'use client';

import type { Route } from 'next';
import type { BacklogFigures } from '@contract/backlog/figures';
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

function defaultBacklog(backlogs: BacklogFigures[]): string | null {
  const active = backlogs.find((entry) => entry.scope.activeMilestone !== null);
  return (active ?? backlogs[0])?.backlog ?? null;
}

/** The path (or the `in` word), then the default: the first backlog with an active milestone, else the first. */
export function useSelectedBacklog(): SelectedBacklog {
  const { figures } = useBacklogFigures();
  const { pathname, words, go } = useViewUrl();
  const backlogs = figures?.backlogs ?? [];
  const fromWord = words.get(IN);
  const wordNamesBacklog = backlogs.some((entry) => entry.backlog === fromWord);
  const name = nameInPath(pathname) ?? (wordNamesBacklog ? fromWord : defaultBacklog(backlogs));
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
