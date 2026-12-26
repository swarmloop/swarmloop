import { applySummaries } from '@contract/backlog/apply-part';
import type { BacklogDecisionView, BacklogSummary } from '@contract/backlog/backlog';
import type { BacklogItemsPart, LiveBacklog } from '@contract/backlog/chat';

/** The backlogs list after an event: the backlog's summary and the time of its newest message. */
export function applyToList(list: BacklogSummary[], entry: LiveBacklog): BacklogSummary[] {
  return applySummaries(list, entry);
}

/**
 * The decisions after an event: the held ones, and the part's decisions with an id above the newest held. An event
 * applied twice, or one for decisions a list read after they were written already holds, adds nothing.
 */
export function appendDecisions(held: BacklogDecisionView[], items: BacklogItemsPart): BacklogDecisionView[] {
  const last = held.at(-1)?.id ?? 0;
  if (items.lastDecisionId === null || items.lastDecisionId <= last) return held;
  return [...held, ...items.decisions.filter((decision) => decision.id > last)];
}
