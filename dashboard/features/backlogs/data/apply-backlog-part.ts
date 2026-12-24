import { applySummaries } from '@contract/backlog/apply-part';
import type { BacklogSummary } from '@contract/backlog/backlog';
import type { LiveBacklog } from '@contract/backlog/chat';

/** The backlogs list after an event: the backlog's summary and the time of its newest message. */
export function applyToList(list: BacklogSummary[], entry: LiveBacklog): BacklogSummary[] {
  return applySummaries(list, entry);
}
