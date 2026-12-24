import { Injectable, Optional } from '@nestjs/common';
import type { OverviewBlock, OverviewMilestonePick, OverviewScope, RunsView } from '../../contract/api';
import type { BacklogFigures, BacklogFiguresView } from '../../contract/backlog/figures';
import { viewPartOf } from '../../contract/views/live-parts';
import { Clock } from '../../core/clock';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { FigureReads } from '../../history/kept-figures/figure-reads';
import { isSpendOnly, type WatchChange } from '../../live/change';
import { LiveWatches } from '../../live/watch-registry';
import { RunListRows } from '../run-queries/run-list/rows';
import { OverviewService } from '../overview/overview.service';
import { figureKeysOf, mergeChanged } from '../overview/shown-changes';
import { BacklogFacts, type BacklogFactsRead } from '../overview/scopes/backlog-facts';
import { allBacklogsOf } from '../overview/scopes/scopes';
import { milestoneCost } from '../../pipeline/backlog/milestone-cost';
import { groupOf } from './backlog-groups';

/**
 * Each backlog's figures, read from kept numbers: the Overview's own scopes of every backlog, kept current as a watched
 * `figures` read that reads again only the backlogs a change names.
 */
@Injectable()
export class BacklogFiguresService {
  constructor(
    private readonly clock: Clock,
    private readonly rows: RunListRows,
    private readonly overview: OverviewService,
    private readonly backlogs: BacklogFacts,
    private readonly figureReads: FigureReads,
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

  /** The figures of every backlog, or of the backlogs with these ids only (the All backlogs scope is then of those alone). */
  async read(backlogIds?: readonly number[]): Promise<BacklogFiguresView> {
    return (await this.readParts(backlogIds)).figures;
  }

  /** What one read holds: the figures, and the run list and backlog facts they were worked out from. */
  private async readParts(
    backlogIds?: readonly number[],
  ): Promise<{ figures: BacklogFiguresView; runs: RunsView; facts: BacklogFactsRead }> {
    const { view: runs } = await this.rows.read();
    const facts = await (backlogIds ? this.backlogs.readOf(backlogIds) : this.backlogs.reread());
    const kept = await this.overview.backlogFiguresOf(facts, backlogIds);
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
    return { figures: { backlogs, all }, runs, facts };
  }

  /**
   * What changed since `held`: the backlogs the changes name (by a backlog change, or by the backlog of a run they name;
   * a run that is gone names every backlog) are read again from their kept numbers and laid over the held view by name,
   * then All backlogs is summed again from the held scopes.
   */
  private async next(
    held: BacklogFiguresView,
    changes: readonly WatchChange[],
  ): Promise<{ part: unknown; state: BacklogFiguresView } | null> {
    const records = await this.repository.listBacklogs();
    const heldNames = new Set(held.backlogs.map(({ backlog }) => backlog));
    const named = await this.namedBy(records, changes);
    const wanted = records.filter(({ name, id }) => named.has(id as number) || !heldNames.has(name));
    const { figures, runs, facts } = await this.readParts(wanted.map(({ id }) => id as number));
    const readByName = new Map(figures.backlogs.map((read) => [read.backlog, read]));
    const heldByName = new Map(held.backlogs.map((figures) => [figures.backlog, figures]));
    const backlogs = records.flatMap(({ name }) => readByName.get(name) ?? heldByName.get(name) ?? []);
    const sentBack = await this.sentBackOf(held, changes);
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

  /** The ids of the backlogs the changes name. */
  private async namedBy(
    records: { id?: number; name: string }[],
    changes: readonly WatchChange[],
  ): Promise<Set<number>> {
    if (changes.some(({ kind }) => kind === 'removed')) return new Set(records.map(({ id }) => id as number));
    const names = changes.flatMap((change) => (change.kind === 'backlog' ? [change.backlog] : []));
    const keys = changes.flatMap((change) =>
      change.kind === 'backlog' || change.kind === 'items' ? [] : [change.key],
    );
    const ofRuns = await this.figureReads.backlogsOfRuns(keys);
    const ofNames = records.filter(({ name }) => names.includes(name)).map(({ id }) => id as number);
    return new Set([...ofRuns, ...ofNames]);
  }

  /** What the runs of no backlog sent back: what the held All backlogs scope showed, and the kept returns of the runs named. */
  private async sentBackOf(held: BacklogFiguresView, changes: readonly WatchChange[]): Promise<Map<string, number>> {
    const sentBack = new Map(held.all.working.runs.map(({ key, sentBack: count }) => [key, count]));
    const keys = changes.flatMap((change) =>
      change.kind === 'backlog' || change.kind === 'items' ? [] : [change.key],
    );
    for (const run of await this.figureReads.runRows(null, { keys })) {
      sentBack.set(run.key, run.returns + run.subtasksReturns);
    }
    return sentBack;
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
