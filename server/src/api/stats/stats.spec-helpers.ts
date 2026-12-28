import type { QuarterRow } from '../../history/kept-figures/figure-reads';
import {
  agentWorkOf,
  limitKey,
  NO_SPLIT,
  PLANNER_STEP,
  quarterOf,
  returnFigures,
} from '../../history/kept-figures/figure-writes';
import type { StatsMedians } from '../../history/stats/range-medians';
import type { StatsRunRow } from '../../history/stats/range-runs';
import type { StatsStallRow } from '../../history/stats/stats.repository';
import { isReturn } from '../../history/visits/loop-detail';
import { localDay } from '../../core/runtime/local-day';
import type { StatsInputs } from './stats';
import { endedBy } from './units';

/** A step row as a test writes it: what one visit or ping recorded. */
export interface FixtureStep {
  runId: number;
  step: string;
  runtime: string;
  model: string | null;
  effort: string | null;
  status: string;
  killReason: string | null;
  usd: number;
  tokensIn: number;
  tokensOut: number;
  durationMs: number;
  finishedAt: string;
  shellEdits: number;
  ping?: boolean;
}

/** A backlog planner turn as a test writes it. */
interface FixtureTurn {
  runtime: string;
  model: string;
  effort: string | null;
  tokensIn: number;
  tokensOut: number;
  usd: number;
  finishedAt: string;
  milestoneId?: number | null;
}

export interface FixtureLoop {
  runId: number;
  counter: string;
  reason: string;
  createdAt: string;
  detail?: string;
}

/** A run as a test writes it: only what the report reads of it. */
export type FixtureRun = Pick<StatsRunRow, 'id' | 'key' | 'status' | 'runtime' | 'createdAt'> &
  Partial<
    Pick<StatsRunRow, 'title' | 'parentRunId' | 'state' | 'mergeOutcome' | 'doneAt' | 'planned' | 'milestoneId'>
  > & {
    prompt: string | null;
  };

/** The rows a test reads in the readable shape of a step, a loop and a turn; `inputsFor` writes them as the writers keep them. */
export interface StatsFixture {
  firstRunAt: string | null;
  runs: FixtureRun[];
  steps: FixtureStep[];
  turns: FixtureTurn[];
  loops: FixtureLoop[];
  stalls: StatsStallRow[];
  /** Quarter rows to keep as they are, besides those the rows above make. */
  kept?: (Partial<QuarterRow> & { at: string })[];
}

/** A quarter row at `at` for a viewer at `tzOffset`: the day its start falls in, a split and the figures of the writer. */
function quarterRow(at: string, tzOffset: number, row: Partial<QuarterRow> = {}): QuarterRow {
  const start = quarterOf(at);
  return {
    ...NO_SPLIT,
    usd: 0,
    tokensIn: 0,
    tokensOut: 0,
    agentMs: 0,
    activeMs: 0,
    visits: 0,
    agentVisits: 0,
    agentMsOfAgents: 0,
    merged: 0,
    closed: 0,
    failed: 0,
    firstTry: 0,
    caughtAndFixed: 0,
    requirementsMet: 0,
    requirementsTotal: 0,
    personMessages: 0,
    limits: {},
    returns: {},
    reasons: {},
    ciReturns: {},
    ...row,
    at: start,
    key: localDay(start, tzOffset),
  };
}

/** What the visit writer keeps for a step row, and the call writer for a ping. */
function stepRow(step: FixtureStep, tzOffset: number): QuarterRow {
  return quarterRow(step.finishedAt, tzOffset, {
    step: step.step,
    runtime: step.runtime,
    model: step.model ?? '',
    effort: step.effort ?? '',
    usd: step.usd,
    tokensIn: step.tokensIn,
    tokensOut: step.tokensOut,
    agentMs: step.ping ? 0 : step.durationMs,
    ...(step.ping ? { agentVisits: 0, agentMsOfAgents: 0 } : agentWorkOf(step)),
    visits: step.ping ? 0 : 1,
    limits: step.ping ? {} : { [limitKey(step.status, step.killReason)]: 1 },
  });
}

/** What the turn writer keeps for an ended turn: its spend and one visit when it named a model or spent. */
function turnRow(turn: FixtureTurn, tzOffset: number): QuarterRow {
  const spent = turn.model !== '' || turn.tokensIn + turn.tokensOut > 0 || turn.usd > 0;
  return quarterRow(turn.finishedAt, tzOffset, {
    milestoneId: turn.milestoneId ?? null,
    step: PLANNER_STEP,
    runtime: turn.runtime,
    model: turn.model,
    effort: turn.effort ?? '',
    usd: turn.usd,
    tokensIn: turn.tokensIn,
    tokensOut: turn.tokensOut,
    visits: spent ? 1 : 0,
    agentVisits: spent ? 1 : 0,
  });
}

/** The run rows: each run's own kept figures, summed from its step and loop rows as its writers add them. */
function runRows(fixture: StatsFixture, durations: Map<number, number>): StatsRunRow[] {
  return fixture.runs.map((run) => {
    const steps = fixture.steps.filter((step) => step.runId === run.id);
    return {
      parentRunId: null,
      doneAt: null,
      state: null,
      mergeOutcome: null,
      planned: 0,
      title: null,
      milestoneId: null,
      ...run,
      backlogId: null,
      spentUsd: steps.reduce((sum, step) => sum + step.usd, 0),
      tokens: steps.reduce((sum, step) => sum + step.tokensIn + step.tokensOut, 0),
      returns: fixture.loops.filter((loop) => loop.runId === run.id && isReturn(loop)).length,
      activeMs: durations.get(run.id) ?? 0,
      shellEdits: steps.reduce((sum, step) => sum + step.shellEdits, 0),
      runtimes: [...new Set(steps.map((step) => step.runtime))],
      requirementsMet: null,
      requirementsTotal: null,
      subtasksUsd: 0,
      subtasksTokens: 0,
      subtasksReturns: 0,
      subtasksActiveMs: 0,
      prompt: run.prompt,
    };
  });
}

/** The medians of a range with no finished run: none worked out. */
export const NO_MEDIANS: StatsMedians = {
  range: { doneMs: null, toMergeMs: null },
  days: new Map(),
  tasks: { medianUsd: null, medianMs: null, medianReturns: null },
  epics: { medianUsd: null, medianMs: null, medianReturns: null },
};

/**
 * The kept inputs of the report for a fixture of readable rows: the quarter rows the writers of each step, loop, turn and
 * merge keep for a viewer at `tzOffset`, and the runs' own rows with their figures. `durations` is each run's active time.
 * The `medians` are what the database worked out, which the statistics only place.
 */
export function inputsFor(
  fixture: StatsFixture,
  durations: Map<number, number>,
  tzOffset: number,
  medians: StatsMedians = NO_MEDIANS,
): StatsInputs {
  const merges = fixture.runs.filter(
    (run) =>
      (run.parentRunId ?? null) === null &&
      !run.planned &&
      run.doneAt &&
      endedBy({ state: run.state ?? null, mergeOutcome: run.mergeOutcome ?? null }) === 'merged',
  );
  const quarters = [
    ...fixture.steps.map((step) => stepRow(step, tzOffset)),
    ...fixture.turns.map((turn) => turnRow(turn, tzOffset)),
    ...fixture.loops
      .filter(isReturn)
      .map((loop) => quarterRow(loop.createdAt, tzOffset, returnFigures(loop) as Partial<QuarterRow>)),
    ...merges.map((run) => quarterRow(run.doneAt as string, tzOffset, { merged: 1 })),
    ...(fixture.kept ?? []).map(({ at, ...row }) => quarterRow(at, tzOffset, row)),
  ];
  const planner = fixture.turns.map((turn) => quarterOf(turn.finishedAt)).sort()[0] ?? null;
  return {
    first: { firstRunAt: fixture.firstRunAt, plannerAt: planner },
    quarters,
    runs: runRows(fixture, durations),
    stalls: fixture.stalls,
    medians,
  };
}
