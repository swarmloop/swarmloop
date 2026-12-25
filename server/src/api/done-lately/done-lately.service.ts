import { Injectable } from '@nestjs/common';
import type { RunsView } from '../../contract/api';
import type { AcceptedMilestone, DoneLatelyItem } from '../../contract/views/overview/done';
import { type PhaseTimes, timed } from '../../core/output/phase-times';
import { BacklogQueries } from '../../pipeline/backlog/queries';
import { doneItems } from './done-items';
import { DoneFigures } from './done-figures';
import { RunListRows } from '../run-queries/run-list/rows';

/**
 * The latest finished items for the Overview, with their cost and returns. The cost and returns of an item come from
 * the figures kept on its runs' rows; its merge request link comes from the final figures stored with a done run.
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
  async fromView(view: RunsView, phases?: PhaseTimes): Promise<DoneLatelyItem[]> {
    return (await this.read(view, phases)).items;
  }

  /** The items and the keys (`${backlog}/${number}`) of the accepted milestones they were worked out from. */
  async baseline(view: RunsView): Promise<{ items: DoneLatelyItem[]; accepted: string[] }> {
    const { items, milestones } = await this.read(view, undefined);
    return { items, accepted: milestones.map(({ backlog, number }) => `${backlog}/${number}`) };
  }

  /** Which of the given milestones of a backlog are accepted now. */
  acceptedAmong(backlog: string, numbers: number[]): Promise<number[]> {
    return this.backlogs.acceptedAmong(backlog, numbers);
  }

  private async read(
    view: RunsView,
    phases: PhaseTimes | undefined,
  ): Promise<{ items: DoneLatelyItem[]; milestones: AcceptedMilestone[] }> {
    const milestones = await timed(phases, 'done lately milestones', () => this.backlogs.acceptedMilestones());
    const picked = doneItems(view.runs, milestones);
    const keysOf = (item: DoneLatelyItem): string[] => {
      const own = new Set(item.runKeys);
      const subtasks = view.runs.flatMap((run) => (run.parentKey && own.has(run.parentKey) ? run.key : []));
      return [...own, ...subtasks];
    };
    const figures = await this.figures.of([...new Set(picked.flatMap(keysOf))], phases);
    const sum = (item: DoneLatelyItem, figure: 'usd' | 'returns') =>
      keysOf(item).reduce((total, key) => total + (figures.get(key)?.[figure] ?? 0), 0);
    const items = picked.map((item) => ({
      ...item,
      usd: sum(item, 'usd'),
      fixes: sum(item, 'returns'),
      mergeRequest: item.milestone ? null : (figures.get(item.key)?.mergeRequest ?? null),
    }));
    return { items, milestones };
  }
}
