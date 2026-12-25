'use client';

import type { BacklogDecisionView } from '@contract/backlog/backlog';
import { getBacklogDecisions } from '../../../lib/endpoints/backlog-endpoints';
import { useAppliedQuery } from '../use-applied-query';
import { appendDecisions } from './apply-backlog-part';

/** The decisions of a backlog, read where it is used, which is when its section opens; an event adds the decisions it carries. */
export function useDecisions(name: string): BacklogDecisionView[] | null {
  const query = useAppliedQuery<BacklogDecisionView[]>({
    key: ['backlog-decisions', name],
    load: () => getBacklogDecisions(name),
    apply: (held, { items }) => (items ? appendDecisions(held, items) : held),
    heeds: (entry) => entry.backlog === name,
  });
  return query.data ?? null;
}
