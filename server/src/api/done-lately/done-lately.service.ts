import { Injectable, type OnModuleDestroy, Optional } from '@nestjs/common';
import type { RunsView } from '../../contract/api';
import type { DoneLatelyItem } from '../../contract/views/overview/done';
import { type PhaseTimes, timed } from '../../core/output/phase-times';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { LiveHub } from '../../live/live.hub';
import { BacklogQueries } from '../../pipeline/backlog/queries';
import { doneItems } from './done-items';
import { KeptFigures, type RunFigures } from './kept-figures';
import { RunListRows } from '../run-queries/run-list-rows';

/**
 * The latest finished items for the Overview, with their cost and returns from the agent call log and the loop log.
 * The live update keeps the figures of a finished item until one of its runs changes; the route reads them fresh.
 */
@Injectable()
export class DoneLatelyService implements OnModuleDestroy {
  private readonly figures: KeptFigures;

  constructor(
    private readonly rows: RunListRows,
    private readonly backlogs: BacklogQueries,
    calls: AgentCallRepository,
    events: EventRepository,
    @Optional() live?: LiveHub,
  ) {
    this.figures = new KeptFigures(calls, events, live);
  }

  onModuleDestroy(): void {
    this.figures.close();
  }

  /** The items with figures read now, as a route answers. */
  async latest(): Promise<DoneLatelyItem[]> {
    const { view } = await this.rows.read();
    return this.itemsOf(view, undefined, (keys) => this.figures.fresh(keys));
  }

  /** The items worked out from a view the caller already read, with the figures it kept of finished items. */
  fromView(view: RunsView, phases?: PhaseTimes): Promise<DoneLatelyItem[]> {
    return this.itemsOf(view, phases, (keys) => this.figures.kept(keys, phases));
  }

  private async itemsOf(
    view: RunsView,
    phases: PhaseTimes | undefined,
    figuresOf: (keys: string[]) => Promise<Map<string, RunFigures>>,
  ): Promise<DoneLatelyItem[]> {
    const milestones = await timed(phases, 'done lately milestones', () => this.backlogs.acceptedMilestones());
    const picked = doneItems(view.runs, milestones);
    const keysOf = (item: DoneLatelyItem): string[] => {
      const own = new Set(item.runKeys);
      const subtasks = view.runs.flatMap((run) => (run.parentKey && own.has(run.parentKey) ? run.key : []));
      return [...own, ...subtasks];
    };
    const figures = await figuresOf([...new Set(picked.flatMap(keysOf))]);
    const sum = (item: DoneLatelyItem, figure: keyof RunFigures) =>
      keysOf(item).reduce((total, key) => total + (figures.get(key)?.[figure] ?? 0), 0);
    return picked.map((item) => ({ ...item, usd: sum(item, 'usd'), fixes: sum(item, 'returns') }));
  }
}
