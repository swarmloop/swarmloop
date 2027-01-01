import type { EntityManager } from 'typeorm';
import { installPostgresTypes } from '../../database/postgres-types';
import { rows, write } from '../../database/raw-query';
import { PLANNER_STEP } from '../../../contract/steps/steps';
import { addToParent, scopeOfRun, scopesOf, type Counts, type ParentFigures } from '../../kept-figures/figure-writes';
import { backlogMessageMoments, personMoments } from '../../kept-figures/person-messages';
import {
  addActiveVisit,
  EMPTY_ACTIVE_PARTS,
  toDurationParts,
  type ActiveParts,
} from '../../runs/reads/active-duration';
import { readPage, type Page, type PageRun } from './kept-figures-page';
import { addPersonMoment, addRunQuarters } from './kept-figures-quarters';
import { FigureSums } from './kept-figures-sums';
import { finishedSql } from '../../stats/finished';

/** How many runs, or turns, one page of the fill holds. It bounds memory only: the migration's transaction holds the writes. */
const PAGE = 200;

/** What folding each run's step rows through the active-time rule gives. */
interface Folded {
  /** What each step row added to its run's active time. */
  addedMs: Map<number, number>;
  /** The active time of each run with step rows. */
  totalMs: Map<number, number>;
  parts: Map<number, ActiveParts>;
}

/** Folds each run's step rows, in id order, through the incremental active-time rule. */
function foldActive(page: Page): Folded {
  const folded: Folded = { addedMs: new Map(), totalMs: new Map(), parts: new Map() };
  const reportMs = new Map(page.steps.map((step) => [step.id, step.reportMs]));
  for (const run of page.runs) {
    const steps = page.steps.filter((step) => step.runId === run.id);
    if (steps.length === 0) continue;
    let parts = EMPTY_ACTIVE_PARTS;
    let total = 0;
    toDurationParts(steps, reportMs).forEach((visit, at) => {
      const added = addActiveVisit(parts, visit);
      parts = added.parts;
      total += added.addedMs;
      folded.addedMs.set(steps[at].id, added.addedMs);
    });
    folded.parts.set(run.id, parts);
    folded.totalMs.set(run.id, total);
  }
  return folded;
}

/** Sets the run columns the fill owns: the active-time parts and the shell edits, and adds each subtask to its parent. */
async function storeRunColumns(manager: EntityManager, page: Page, folded: Folded): Promise<void> {
  for (const [runId, parts] of folded.parts) {
    await write(manager, 'UPDATE runs SET active_parts = CAST(:parts AS jsonb) WHERE id = :runId', {
      parts: JSON.stringify(parts),
      runId,
    });
  }
  await write(
    manager,
    `UPDATE runs SET shell_edits = COALESCE((SELECT SUM(s.shell_edits) FROM step_stats s WHERE s.run_id = runs.id AND ${finishedSql('s')}), 0)
     WHERE id IN (:...ids)`,
    { ids: page.runs.map((run) => run.id) },
  );
  const parents = new Map<number, ParentFigures>();
  for (const run of page.runs.filter((each) => each.parentRunId !== null)) {
    const kept = parents.get(run.parentRunId as number) ?? { usd: 0, tokens: 0, returns: 0, activeMs: 0 };
    parents.set(run.parentRunId as number, {
      usd: kept.usd + run.spentUsd,
      tokens: kept.tokens + run.tokens,
      returns: kept.returns + run.returns,
      activeMs: kept.activeMs + (folded.totalMs.get(run.id) ?? 0),
    });
  }
  for (const [parentId, figures] of parents) await addToParent(manager, parentId, figures);
}

/**
 * The all-time sets of the Overview for one run: a task is a merged run with no subtasks or a merged subtask, and
 * merged on the first try when it has no return of its own; an epic is a merged run with subtasks; a counted top-level
 * run that failed is a failure. A run of a planned backlog task is in none.
 */
function addAllTime(sums: FigureSums, run: PageRun, scopes: string[]): void {
  if (run.planned === 1) return;
  const topLevel = run.parentRunId === null;
  if (run.merged && (!topLevel || run.children === 0)) {
    sums.addTotals(scopes, { merged: 1, mergedTaskUsd: run.spentUsd, firstTry: run.returns === 0 ? 1 : 0 });
  }
  if (run.merged && topLevel && run.children > 0) {
    sums.addTotals(scopes, {
      epicsMerged: 1,
      epicUsd: run.familyUsd,
      epicTasks: run.tasks,
      epicReturns: run.familyReturns,
      priciestEpic: { key: run.key, usd: run.familyUsd },
    });
  }
  if (topLevel && run.status === 'failed') sums.addTotals(scopes, { failed: 1 });
}

async function fillRunPage(manager: EntityManager, page: Page): Promise<void> {
  const sums = new FigureSums();
  const folded = foldActive(page);
  await storeRunColumns(manager, page, folded);
  for (const run of page.runs) {
    const { scopes } = scopeOfRun(run.backlogId, run.milestoneId);
    const returns: Counts = {};
    for (const loop of page.returns.filter((each) => each.runId === run.id)) {
      returns[loop.counter] = (returns[loop.counter] ?? 0) + 1;
    }
    sums.addTotals(scopes, {
      taskUsd: run.spentUsd,
      tokens: run.tokens,
      activeMs: folded.totalMs.get(run.id) ?? 0,
      returns,
    });
    addAllTime(sums, run, scopes);
  }
  addRunQuarters(sums, page, folded.addedMs);
  const runs = new Map(page.runs.map((run) => [run.id, run]));
  for (const moment of await personMoments(manager, [...runs.keys()])) addPersonMoment(sums, moment, runs);
  await sums.flush(manager);
}

interface PageTurn {
  id: number;
  backlogId: number;
  milestoneId: number | null;
  runtime: string;
  model: string;
  effort: string;
  tokensIn: number;
  tokensOut: number;
  usd: number;
  at: string;
  /** Still running or waiting with no end time. */
  open: boolean;
}

/**
 * Each backlog planner turn: its spend and tokens to its backlog and milestone, and, once it ended, to its quarter under
 * the planner step. A turn still open has no quarter row yet: its writer adds the whole turn when its end is written.
 */
async function fillTurns(manager: EntityManager): Promise<void> {
  for (let after = 0; ;) {
    const turns = await rows<PageTurn>(
      manager,
      `SELECT id, backlog_id AS "backlogId", milestone_id AS "milestoneId", runtime, model, COALESCE(effort, '') AS effort,
         tokens_in AS "tokensIn", tokens_out AS "tokensOut", usd, COALESCE(finished_at, created_at) AS at,
         (finished_at IS NULL AND status IN ('running', 'waiting')) AS open
       FROM backlog_turns WHERE id > :after ORDER BY id LIMIT :limit`,
      { after, limit: PAGE },
    );
    const sums = new FigureSums();
    for (const turn of turns) {
      const { backlogId, milestoneId, runtime, model, effort } = turn;
      if (!turn.open) {
        sums.addQuarter(
          turn.at,
          { backlogId, milestoneId, step: PLANNER_STEP, runtime, model, effort },
          { usd: turn.usd, tokensIn: turn.tokensIn, tokensOut: turn.tokensOut },
        );
      }
      sums.addTotals(scopesOf(backlogId, milestoneId), {
        plannerUsd: turn.usd,
        tokens: turn.tokensIn + turn.tokensOut,
      });
    }
    await sums.flush(manager);
    if (turns.length < PAGE) return;
    after = turns[turns.length - 1].id;
  }
}

/**
 * Fills the kept figures once from the rows stored before: each run's active-time parts, shell edits and subtasks'
 * totals, each chat's spend, the totals per scope and the quarter rows, through the same add helpers and rules as the
 * writers. A run's requirements stay null: the requirements catch-up pass fills them.
 */
export async function fillKeptFigures(manager: EntityManager): Promise<void> {
  // The fill adds up what it reads: a count must be a number, whichever connection runs the migration.
  installPostgresTypes();
  for (let after = 0; ;) {
    const ids = (
      await rows<{ id: number }>(manager, 'SELECT id FROM runs WHERE id > :after ORDER BY id LIMIT :limit', {
        after,
        limit: PAGE,
      })
    ).map(({ id }) => id);
    if (ids.length === 0) break;
    await fillRunPage(manager, await readPage(manager, ids));
    if (ids.length < PAGE) break;
    after = ids[ids.length - 1];
  }
  await write(
    manager,
    `INSERT INTO chat_spend (chat_id, usd) SELECT chat_id, SUM(own_usd) FROM agent_exchanges WHERE chat_id IS NOT NULL GROUP BY chat_id
     ON CONFLICT (chat_id) DO UPDATE SET usd = chat_spend.usd + excluded.usd`,
  );
  await fillTurns(manager);
  const sums = new FigureSums();
  for (const moment of await backlogMessageMoments(manager)) addPersonMoment(sums, moment, new Map());
  await sums.flush(manager);
}
