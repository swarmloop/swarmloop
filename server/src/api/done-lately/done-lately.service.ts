import { Injectable } from '@nestjs/common';
import type { RunsView } from '../../contract/api';
import type { DoneLatelyItem } from '../../contract/views/overview/done';
import { type PhaseTimes, timed } from '../../core/output/phase-times';
import { BacklogQueries } from '../../pipeline/backlog/queries';
import { doneItems } from './done-items';
import { DoneFigures, type RunFigures } from './done-figures';
import { RunListRows } from '../run-queries/run-list-rows';

/**
 * The latest finished items for the Overview, with their cost and returns. A finished item's figures are the ones
 * stored on its runs when they were done; a run that is not done is read from the agent call log and the loop log.
 */
@Injectable()
export class DoneLatelyService {
  constructor(
    private readonly rows: RunListRows,
    private readonly backlogs: BacklogQueries,
    private readonly figures: DoneFigures,
  ) {}

  /** The items as a route answers, from a list read now. */
  async latest(): Promise<DoneLatelyItem[]> {
    const { view } = await this.rows.read();
    return this.fromView(view);
  }

  /** The items worked out from a view the caller already read. */
  fromView(view: RunsView, phases?: PhaseTimes): Promise<DoneLatelyItem[]> {
    return this.itemsOf(view, phases);
  }

  private async itemsOf(view: RunsView, phases: PhaseTimes | undefined): Promise<DoneLatelyItem[]> {
    const milestones = await timed(phases, 'done lately milestones', () => this.backlogs.acceptedMilestones());
    const picked = doneItems(view.runs, milestones);
    const keysOf = (item: DoneLatelyItem): string[] => {
      const own = new Set(item.runKeys);
      const subtasks = view.runs.flatMap((run) => (run.parentKey && own.has(run.parentKey) ? run.key : []));
      return [...own, ...subtasks];
    };
    const figures = await this.figures.of([...new Set(picked.flatMap(keysOf))], phases);
    const sum = (item: DoneLatelyItem, figure: keyof RunFigures) =>
      keysOf(item).reduce((total, key) => total + (figures.get(key)?.[figure] ?? 0), 0);
    return picked.map((item) => ({ ...item, usd: sum(item, 'usd'), fixes: sum(item, 'returns') }));
  }
}
