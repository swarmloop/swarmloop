import { Injectable, Optional } from '@nestjs/common';
import type { OverviewBlock, OverviewMilestonePick, OverviewScope, RunsView } from '../../contract/api';
import type { BacklogFigures, BacklogFiguresView } from '../../contract/backlog/figures';
import { viewPartOf } from '../../contract/views/live-parts';
import { Clock } from '../../core/clock';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { BacklogRecord } from '../../history/backlog/writers';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { isSpendOnly, type WatchChange } from '../../live/change';
import { LiveWatches } from '../../live/watch-registry';
import { RunListRows } from '../run-queries/run-list/rows';
import { OverviewService, workingKeysOf } from '../overview/overview.service';
import { figureKeysOf, mergeChanged } from '../overview/shown-changes';
import { BacklogFacts, type BacklogFactsRead, type HeldBacklogFacts } from '../overview/scopes/backlog-facts';
import { allBacklogsOf } from '../overview/scopes/scopes';
import { milestoneCost } from '../../pipeline/backlog/milestone-cost';
import { groupOf } from './backlog-groups';

/**
 * Each backlog's figures, read from kept numbers: the Overview's own scopes of every backlog, kept current as a watched
 * `figures` read that works out again only the backlogs a change names, from the held backlog facts.
 */
@Injectable()
export class BacklogFiguresService {
  constructor(
    private readonly clock: Clock,
    private readonly rows: RunListRows,
    private readonly overview: OverviewService,
    private readonly figures: FigureReads,
    private readonly backlogs: BacklogFacts,
    private readonly repository: BacklogRepository,
    @Optional() watches?: LiveWatches,
  ) {
    watches?.define('figures', {
      first: async () => {
        const view = await this.read();
        return { part: { view }, state: view };
      },
      next: (_query, _login, state, changes) => this.next(state as BacklogFiguresView, changes),
      heeds: (changes, backlogChanges) => {
        // An in-flight spend moves no stored figure.
        const stored = changes.filter((change) => !isSpendOnly(change));
        return figureKeysOf(stored).length > 0 || mergeChanged(stored) || backlogChanges.length > 0;
      },
    });
  }

  /** The figures of every backlog, worked out from a whole read of the facts. */
  async read(): Promise<BacklogFiguresView> {
    const { view: runs } = await this.rows.read();
    const { facts, sentBack } = await this.backlogs.rereadWithReturns(workingKeysOf(runs));
    return this.figuresOf(facts, runs, sentBack);
  }

  /**
   * The figures of the backlogs of `facts`, from what the database counted over their runs, the run list `runs` and the
   * returns of the runs working now (`sentBack`, by key).
   */
  private figuresOf(
    facts: HeldBacklogFacts,
    runs: RunsView,
    sentBack: ReadonlyMap<string, number>,
  ): BacklogFiguresView {
    const kept = this.overview.backlogFiguresOf(facts, sentBack);
    const now = this.clock.now();
    const scopes = kept.scopesOf(runs, facts, now, facts.costs);
    const milestones = kept.milestonesOf(runs, facts);
    const proposed = proposedOf(facts, kept.blocksByMilestone(now, proposedReads(facts)));
    const all = scopes.find(({ backlog }) => backlog === null) as OverviewScope;
    const backlogs = facts.backlogs.flatMap((record): BacklogFigures[] => {
      const scope = scopes.find(({ backlog }) => backlog === record.name);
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
          active: milestones.find(({ backlog }) => backlog === record.name) ?? null,
          changedAt: record.changedAt,
        },
      ];
    });
    return { backlogs, all };
  }

  /**
   * What changed since `held`: the backlogs the changes name (by a backlog change, or by the backlog of a run they name;
   * a run that is gone names every backlog) are worked out again from the held facts and laid over the held
   * view by name, then All backlogs is summed again from the held scopes. The backlogs' own records come from one read,
   * because a run write moves a backlog's change time and a run change reads no backlog.
   */
  private async next(
    held: BacklogFiguresView,
    changes: readonly WatchChange[],
  ): Promise<{ part: unknown; state: BacklogFiguresView } | null> {
    const records = await this.repository.listBacklogs();
    const facts = await this.backlogs.held();
    const heldNames = new Set(held.backlogs.map(({ backlog }) => backlog));
    const named = await this.namedBy(records, changes);
    const wanted = records.filter(({ name, id }) => named.has(id as number) || !heldNames.has(name));
    const { view: runs } = await this.rows.read();
    const sentBack = await this.figures.returnsOf(null, workingKeysOf(runs));
    const read = this.figuresOf(scopedTo(facts, wanted), runs, sentBack);
    const readByName = new Map(read.backlogs.map((figures) => [figures.backlog, figures]));
    const heldByName = new Map(held.backlogs.map((figures) => [figures.backlog, figures]));
    const backlogs = records.flatMap(({ name }) => readByName.get(name) ?? heldByName.get(name) ?? []);
    const scopes = backlogs.map(({ scope }) => scope);
    const loose = runs.runs.filter((run) => !scopes.some(({ backlog }) => backlog === run.backlog?.name));
    const all = allBacklogsOf(scopes, {
      runs: loose,
      readiness: facts.readiness,
      now: this.clock.now(),
      sentBackOf: (key) => sentBack.get(key) ?? 0,
    });
    const state: BacklogFiguresView = { backlogs, all };
    const part = viewPartOf(held, state);
    return part && { part, state };
  }

  /** The ids of the backlogs the changes name: by a backlog change, or by the backlog of a run they name. */
  private async namedBy(records: readonly BacklogRecord[], changes: readonly WatchChange[]): Promise<Set<number>> {
    if (changes.some(({ kind }) => kind === 'removed')) return new Set(records.map(({ id }) => id as number));
    const names = changes.flatMap((change) => (change.kind === 'backlog' ? [change.backlog] : []));
    const ofRuns = await this.figures.backlogIdsOf([...keysOf(changes)]);
    const ofNames = records.filter(({ name }) => names.includes(name)).map(({ id }) => id as number);
    return new Set([...ofRuns, ...ofNames]);
  }
}

/** The held facts of the backlogs with these records only: the records as read now, their milestones and task rows. */
function scopedTo(facts: HeldBacklogFacts, records: readonly BacklogRecord[]): HeldBacklogFacts {
  const ids = new Set(records.map(({ id }) => id));
  return {
    ...facts,
    backlogs: [...records],
    milestones: facts.milestones.filter(({ backlogId }) => ids.has(backlogId)),
    tasks: facts.tasks.filter(({ backlogId }) => ids.has(backlogId)),
    settled: facts.settled.filter(({ backlogId }) => ids.has(backlogId)),
  };
}

/** The keys of the runs the changes name. */
const keysOf = (changes: readonly WatchChange[]): Set<string> =>
  new Set(changes.flatMap((change) => (change.kind === 'backlog' || change.kind === 'items' ? [] : [change.key])));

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
