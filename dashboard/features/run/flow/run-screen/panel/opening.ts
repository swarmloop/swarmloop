import type { FlowView } from '@contract/api';
import type { RunTab } from '../../../../../lib/view-paths';
import { waitsForPerson } from '../../../conversation/words';

/** How many questions the page's open items hold: the number the Planner tab shows. */
export const openQuestionCount = (items: FlowView['items']): number =>
  items.filter((item) => item.kind === 'question').length;

/** The tab a run opens on: the URL's tab, else Planner for a run that needs the person, Subtasks for an epic, Status for the rest. */
export function openingTab(flow: FlowView, urlTab: RunTab | null): RunTab {
  if (urlTab) {
    return urlTab;
  }
  if (openQuestionCount(flow.items) > 0 || waitsForPerson(flow)) {
    return 'planner';
  }
  return flow.tasks?.length ? 'subtasks' : 'status';
}
