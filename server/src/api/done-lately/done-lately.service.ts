import { Injectable } from '@nestjs/common';
import type { RunsView } from '../../contract/api';
import type { DoneLatelyItem } from '../../contract/views/overview/done';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { BacklogQueries } from '../../pipeline/backlog/queries';
import { isReturn } from '../stats/counting';
import { doneItems } from './done-items';
import { RunListRows } from '../run-queries/run-list-rows';

/** The latest finished items for the Overview, with their cost from one read of the agent call log. */
@Injectable()
export class DoneLatelyService {
  constructor(
    private readonly rows: RunListRows,
    private readonly backlogs: BacklogQueries,
    private readonly calls: AgentCallRepository,
    private readonly events: EventRepository,
  ) {}

  async latest(): Promise<DoneLatelyItem[]> {
    return this.fromView((await this.rows.read()).view);
  }

  /** The items worked out from a view the caller already read. */
  async fromView(view: RunsView): Promise<DoneLatelyItem[]> {
    const picked = doneItems(view.runs, await this.backlogs.acceptedMilestones());
    const keysOf = (item: DoneLatelyItem): string[] => {
      const own = new Set(item.runKeys);
      const subtasks = view.runs.flatMap((run) => (run.parentKey && own.has(run.parentKey) ? run.key : []));
      return [...own, ...subtasks];
    };
    const keys = [...new Set(picked.flatMap(keysOf))];
    const [spend, loops] = await Promise.all([this.calls.spendOfRuns(keys), this.events.loopsOfRuns(keys)]);
    const returns = new Map<string, number>();
    for (const loop of loops.filter(isReturn)) {
      returns.set(loop.runKey, (returns.get(loop.runKey) ?? 0) + 1);
    }
    return picked.map((item) => ({
      ...item,
      usd: keysOf(item).reduce((sum, key) => sum + (spend.get(key) ?? 0), 0),
      fixes: keysOf(item).reduce((sum, key) => sum + (returns.get(key) ?? 0), 0),
    }));
  }
}
