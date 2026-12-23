import { Injectable, Optional } from '@nestjs/common';
import type { OverviewBlock, OverviewMilestonePick, OverviewScope } from '../../contract/api';
import type { BacklogFigures, BacklogFiguresView } from '../../contract/backlog/figures';
import { viewRead } from '../../contract/views/live-parts';
import { Clock } from '../../core/clock';
import { isSpendOnly } from '../../live/change';
import { LiveWatches } from '../../live/watch-registry';
import { RunListRows } from '../run-queries/run-list/rows';
import { AllTimeFactsService } from '../overview/all-time-facts';
import { OverviewService } from '../overview/overview.service';
import { BacklogFacts, type BacklogFactsRead } from '../overview/scopes/backlog-facts';
import { milestoneCost } from '../../pipeline/backlog/milestone-cost';
import { groupOf } from './backlog-groups';

/** Each backlog's figures, counted on each read by the Overview's own computation, and kept current as a watched `figures` read. */
@Injectable()
export class BacklogFiguresService {
  constructor(
    private readonly clock: Clock,
    private readonly rows: RunListRows,
    private readonly overview: OverviewService,
    private readonly allTime: AllTimeFactsService,
    private readonly backlogs: BacklogFacts,
    @Optional() watches?: LiveWatches,
  ) {
    const watched = viewRead<unknown, BacklogFiguresView>((query) => this.read((query as { tz: number }).tz));
    watches?.define('figures', {
      first: (query, login) => watched.first(query, login),
      next: (query, login, state) => watched.next(query, login, state as BacklogFiguresView),
      // An in-flight spend moves no stored figure.
      heeds: (changes, backlogChanges) => changes.some((change) => !isSpendOnly(change)) || backlogChanges.length > 0,
    });
  }

  async read(tzOffset: number): Promise<BacklogFiguresView> {
    const { view } = await this.rows.read();
    const figures = await this.overview.figuresOf('all', tzOffset);
    const facts = await this.backlogs.reread();
    const now = this.clock.now();
    const answer = figures.answer(view, await this.allTime.of(view), facts, now);
    const proposed = proposedOf(facts, figures.blocksByMilestone(now, proposedReads(facts)));
    const all = answer.scopes.find(({ backlog }) => backlog === null) as OverviewScope;
    const backlogs = facts.backlogs.flatMap((record): BacklogFigures[] => {
      const scope = answer.scopes.find(({ backlog }) => backlog === record.name);
      if (!scope) return [];
      const { group, shown } = groupOf({
        milestones: facts.milestones.filter(({ backlogId }) => backlogId === record.id),
        active: scope.milestones.find(({ status }) => status === 'active'),
      });
      return [
        {
          backlog: record.name,
          scope,
          proposed: proposed.get(record.name) ?? [],
          group,
          shown,
          active: answer.milestones.find(({ backlog }) => backlog === record.name) ?? null,
          changedAt: record.changedAt,
        },
      ];
    });
    return { backlogs, all };
  }
}

/** What `blocksByMilestone` reads for the proposed milestones: no estimate, their kept cost, the backlog's repository count. */
function proposedReads(facts: BacklogFactsRead) {
  const repositories = new Map(facts.backlogs.map(({ name, repositories: list }) => [name, list.length]));
  return {
    milestones: facts.milestones.filter(({ status }) => status === 'proposed'),
    etaOf: () => null,
    costOf: (id: number) => facts.costs.get(id) ?? milestoneCost(undefined),
    repositoriesOf: (name: string) => repositories.get(name) ?? 0,
  };
}

/** The proposed milestones of each backlog by name, by number, each with its block. */
function proposedOf(
  facts: BacklogFactsRead,
  blocks: ReadonlyMap<number, OverviewBlock>,
): Map<string, OverviewMilestonePick[]> {
  const byBacklog = new Map<string, OverviewMilestonePick[]>();
  const proposed = facts.milestones.filter(({ status }) => status === 'proposed').sort((a, b) => a.number - b.number);
  for (const { id, backlogName, number, title, goal, status } of proposed) {
    const block = blocks.get(id);
    if (block)
      byBacklog.set(backlogName, [...(byBacklog.get(backlogName) ?? []), { number, title, goal, status, block }]);
  }
  return byBacklog;
}
