import { applyDecisions, applySummaries } from '@contract/backlog/apply-part';
import type { BacklogDecisionView, BacklogSummary } from '@contract/backlog/backlog';
import type { BacklogItemsPart, LiveBacklog } from '@contract/backlog/chat';

/** The backlogs list after an event: the backlog's summary and the time of its newest message. */
export function applyToList(list: BacklogSummary[], entry: LiveBacklog): BacklogSummary[] {
  return applySummaries(list, entry);
}

/** The decisions after an event, as the contract's rule gives them: the ended ones leave, the new ones are added. */
export function appendDecisions(held: BacklogDecisionView[], items: BacklogItemsPart): BacklogDecisionView[] {
  return applyDecisions(held, items);
}
