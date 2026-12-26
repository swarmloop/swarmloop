import type { BacklogFigures, BacklogFiguresView } from '@contract/backlog/figures';
import type { OverviewMilestone, OverviewMilestonePick, OverviewScope } from '@contract/api';
import { overviewScopes } from './overview-scopes';

function activeOf(backlog: string, pick: OverviewMilestonePick, blocked: number): OverviewMilestone {
  const { tasks } = pick.block;
  return {
    backlog,
    number: pick.number,
    title: pick.title,
    merged: tasks.merged,
    running: tasks.running,
    waiting: tasks.waiting,
    blocked,
    total: tasks.total,
    percent: tasks.percent,
    cost: { usd: pick.block.money.total.usd, tasksUsd: pick.block.money.total.tasksUsd, plannerUsd: 6.5 },
    upNext: [],
  };
}

/** The figures of the list mockup: one working backlog, one not started and one done. */
export function backlogFiguresView(): BacklogFiguresView {
  const [crm, swarmloop, all] = overviewScopes() as [OverviewScope, OverviewScope, OverviewScope];
  const [accepted, active, queued] = crm.milestones as [
    OverviewMilestonePick,
    OverviewMilestonePick,
    OverviewMilestonePick,
  ];
  const working: BacklogFigures = {
    backlog: 'inshop-crm-legacy-rewrite',
    scope: crm,
    proposed: [{ ...queued, number: 3, title: 'Archive', status: 'proposed' }],
    group: 'working',
    shown: active.number,
    active: activeOf('inshop-crm-legacy-rewrite', active, 1),
    changedAt: '2026-01-07T09:27:00.000Z',
  };
  const notStarted: BacklogFigures = {
    backlog: 'billing',
    scope: {
      ...all,
      backlog: 'billing',
      activePercent: 0,
      activeMilestone: 2,
      working: { runs: [], count: 0 },
      milestones: [accepted, { ...queued, number: 2, status: 'active' }],
    },
    proposed: [],
    group: 'not-started',
    shown: 2,
    active: activeOf('billing', queued, 0),
    changedAt: '2026-01-05T12:00:00.000Z',
  };
  const done: BacklogFigures = {
    backlog: 'swarmloop',
    scope: {
      ...swarmloop,
      activePercent: null,
      activeMilestone: null,
      working: { runs: [], count: 0 },
      milestones: [{ ...accepted, number: 1, title: 'One look' }],
    },
    proposed: [],
    group: 'done',
    shown: 1,
    active: null,
    changedAt: '2025-12-31T08:00:00.000Z',
  };
  return { backlogs: [working, notStarted, done], all };
}

/** One figures entry per name, the three mockup entries in turn, so a list of many backlogs shows every group. */
export function backlogFiguresFor(names: string[]): BacklogFiguresView {
  const view = backlogFiguresView();
  const templates = view.backlogs;
  return {
    ...view,
    backlogs: names.map((name, index) => ({
      ...templates[index % templates.length],
      backlog: name,
      scope: { ...templates[index % templates.length].scope, backlog: name },
    })),
  };
}

/**
 * The figures entry of the backlog that `dropMilestoneBacklog` makes: M1 is active and M2 proposed with its own figures.
 * The milestones in `gone` are left out, as the figures show them after their delete.
 */
export function dropFigures(name: string, gone: readonly number[] = []): BacklogFigures {
  const [working] = backlogFiguresView().backlogs as [BacklogFigures];
  const [, active, queued] = working.scope.milestones as [
    OverviewMilestonePick,
    OverviewMilestonePick,
    OverviewMilestonePick,
  ];
  const picks: OverviewMilestonePick[] = [
    { ...active, number: 1, title: 'Steady' },
    { ...queued, number: 2, title: 'Dropped', status: 'proposed' as const },
  ].filter((pick) => !gone.includes(pick.number));
  return {
    ...working,
    backlog: name,
    scope: { ...working.scope, backlog: name, milestones: picks, activeMilestone: 1, items: null },
    proposed: [],
    shown: 1,
    active: working.active && { ...working.active, backlog: name, number: 1, title: 'Steady' },
  };
}
