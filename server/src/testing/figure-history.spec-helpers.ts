import { DataSource, type EntityManager } from 'typeorm';
import { renderProjects } from '../config/agents/checkout-path';
import { addToQuarter, NO_SPLIT } from '../history/kept-figures/figure-writes';
import { RunRepository } from '../history/runs/run.repository';
import { writeRunState } from '../history/run-state';
import { LiveHub } from '../live/live.hub';
import { buildScenario, type Scenario } from './live-pages-scenario.spec-helpers';
import type { TestApp } from './test-app';

/** The instant the history is built at: its own day is today, so every seeded day and the scenario's runs are past ones. */
export const FIGURE_DAY = '2026-12-01T12:00:00.000Z';

/** How much history a backlog holds: its tasks, and the past days of quarter rows. */
export interface FigureHistory {
  tasks: number;
  days: number;
}

export const FEW: FigureHistory = { tasks: 20, days: 10 };
export const MANY: FigureHistory = { tasks: 400, days: 100 };

/** When the added tasks merged: before FIGURE_DAY. */
const MERGED_AT = '2026-11-30T10:00:00Z';
const SHIPPED = { merged: { demo: { sha: 'abc', by: 'person', at: MERGED_AT, url: 'https://host.example/pull/1' } } };
const DAY_MS = 24 * 3_600_000;
/** The first run key of the tasks the history adds to the scenario's own. */
const FIRST_KEY = 1000;
/** The scenario's own tasks: one accepted, three active and one proposed. */
const SCENARIO_TASKS = 5;
/** The hours of the quarters a day holds. */
const HOURS = [8, 12, 16];

/** A task is its run's row: this one is done and merged, as a shipped task of the accepted milestone is, with no flow of its own. */
async function addMergedTask(app: TestApp, scenario: Scenario, at: number): Promise<void> {
  const runs = app.app.get(RunRepository);
  const slug = `merged-${at}`;
  const run = Object.assign(runs.newWaitingRun(`PROJ-${FIRST_KEY + at}`, null, 'test-admin'), {
    backlogId: scenario.backlogId,
    milestoneId: scenario.acceptedMilestoneId,
    taskId: slug,
    position: 2 + at,
    title: `Task ${slug}`,
    prompt: `Do ${slug}`,
    projects: renderProjects(['demo']),
    files: JSON.stringify([`src/${slug}.ts`]),
    taskStatus: 'merged',
    merged: JSON.stringify({ demo: 'abc' }),
  });
  writeRunState(run, { status: 'done', currentStep: 'done', doneAt: MERGED_AT, merge: SHIPPED });
  await runs.insertRun(run);
}

/** The tasks the accepted milestone is short of, stored before any page opens: the dashboard is not told of each row. */
async function addMergedTasks(app: TestApp, scenario: Scenario, count: number): Promise<void> {
  const quiet = jest.spyOn(app.app.get(LiveHub), 'changed').mockImplementation(() => undefined);
  try {
    for (let at = 0; at < count; at += 1) await addMergedTask(app, scenario, at);
  } finally {
    quiet.mockRestore();
  }
}

/** The quarter rows of one past day, written in the caller's transaction as the writers of a visit and a merge write them. */
async function addDay(scenario: Scenario, manager: EntityManager, day: string): Promise<void> {
  const split = {
    ...NO_SPLIT,
    backlogId: scenario.backlogId,
    milestoneId: scenario.acceptedMilestoneId,
    step: 'implement',
    runtime: 'claude',
    model: 'm',
  };
  for (const [at, hour] of HOURS.entries()) {
    const when = `${day}T${String(hour).padStart(2, '0')}:00:00.000Z`;
    await addToQuarter(manager, when, split, {
      usd: 0.25,
      tokensIn: 1000,
      tokensOut: 200,
      agentMs: 60_000,
      visits: 1,
      ...(at === 0 ? { merged: 1 } : {}),
    });
  }
}

/**
 * The scenario's backlog grown to `tasks` tasks and `days` past days of figures, through the writers that keep them: the
 * added tasks are merged in the accepted milestone, so the active milestone keeps its size, and every day's quarters are
 * written in one transaction with addToQuarter. The clock stands on FIGURE_DAY.
 */
export async function buildFigureHistory(app: TestApp, size: FigureHistory): Promise<Scenario> {
  app.clock.advance(Date.parse(FIGURE_DAY) - app.clock.now());
  const scenario = await buildScenario(app);
  await addMergedTasks(app, scenario, Math.max(0, size.tasks - SCENARIO_TASKS));
  const today = Date.parse(FIGURE_DAY.slice(0, 10));
  await app.app.get(DataSource).transaction(async (manager) => {
    for (let back = 1; back <= size.days; back += 1) {
      await addDay(scenario, manager, new Date(today - back * DAY_MS).toISOString().slice(0, 10));
    }
  });
  await app.settled();
  return scenario;
}
