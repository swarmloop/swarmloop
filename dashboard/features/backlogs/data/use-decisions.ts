'use client';

import { useQuery } from '@tanstack/react-query';
import type { BacklogDecisionView } from '@contract/backlog/backlog';
import { getBacklogDecisions } from '../../../lib/endpoints/backlog-endpoints';

/** The decisions of a backlog, read where it is used, which is when its section opens; a new decision, which moves the count, reads them again. */
export function useDecisions(name: string, count: number): BacklogDecisionView[] | null {
  const query = useQuery({
    queryKey: ['backlog-decisions', name, count],
    queryFn: () => getBacklogDecisions(name),
  });
  return query.data ?? null;
}
