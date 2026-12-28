import type { OverviewScope } from './scopes';

/** What `GET /overview` answers and the `overview` event sends: one entry per backlog, then All backlogs. */
export interface OverviewView {
  /** One entry per backlog in backlog id order, then All backlogs with `backlog: null`. */
  scopes: OverviewScope[];
}
