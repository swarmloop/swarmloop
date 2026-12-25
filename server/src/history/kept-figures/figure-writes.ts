import type { EntityManager } from 'typeorm';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { rows, write } from '../database/raw-query';
import type { RunEntity } from '../entities';
import { readLoopDetail } from '../visits/loop-detail';
import { noteQuarter } from './quarter-commits';

/** A count by raw key. */
export type Counts = Record<string, number>;

const QUARTER_MS = 15 * 60 * 1000;

/** The ISO start of the UTC quarter hour that holds a time. */
export function quarterOf(iso: string): string {
  const ms = Date.parse(iso);
  return new Date(ms - (ms % QUARTER_MS)).toISOString();
}

/** What a quarter row is split by. A split with no value has null ids and '' texts. */
export interface QuarterSplit {
  backlogId: number | null;
  milestoneId: number | null;
  step: string;
  runtime: string;
  model: string;
  effort: string;
}

export const NO_SPLIT: QuarterSplit = {
  backlogId: null,
  milestoneId: null,
  step: '',
  runtime: '',
  model: '',
  effort: '',
};

/** The numeric figures of a quarter row. */
export const QUARTER_NUMBERS = [
  'usd',
  'tokensIn',
  'tokensOut',
  'agentMs',
  'activeMs',
  'visits',
  'agentVisits',
  'agentMsOfAgents',
  'merged',
  'closed',
  'failed',
  'firstTry',
  'caughtAndFixed',
  'requirementsMet',
  'requirementsTotal',
  'personMessages',
] as const;

/** The counts by raw key of a quarter row. */
export const QUARTER_COUNTS = ['limits', 'returns', 'reasons', 'ciReturns'] as const;

/** What a quarter row adds: its numbers, and its counts by raw key. */
export type QuarterFigures = Partial<Record<(typeof QUARTER_NUMBERS)[number], number>> &
  Partial<Record<(typeof QUARTER_COUNTS)[number], Counts>>;

/** The numeric figures of a scope's totals, besides the priciest epic. */
export const TOTAL_NUMBERS = [
  'taskUsd',
  'plannerUsd',
  'tokens',
  'merged',
  'mergedTaskUsd',
  'failed',
  'firstTry',
  'activeMs',
  'requirementsMet',
  'requirementsTotal',
  'personMessages',
  'epicsMerged',
  'epicUsd',
  'epicTasks',
  'epicReturns',
] as const;

/** What a scope's totals add. `priciestEpic` replaces the kept one only when it costs more. */
export type TotalFigures = Partial<Record<(typeof TOTAL_NUMBERS)[number], number>> & {
  returns?: Counts;
  /** The returns by kind (`returnKindOf`): what a reader needs when a kind depends on the reason, not on the counter alone. */
  kinds?: Counts;
  priciestEpic?: { key: string; usd: number };
};

/** The column of a figure's camelCase name. */
export const snake = (name: string): string => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/**
 * The figures a row takes back: every number and every count of `figures` below zero, for the add helpers to subtract.
 * A priciest epic is a maximum, not a sum, and has no negation.
 */
export function negated<Figures extends QuarterFigures | TotalFigures>(figures: Figures): Figures {
  const negatedCounts = (counts: Counts): Counts =>
    Object.fromEntries(Object.entries(counts).map(([key, count]) => [key, -count]));
  return Object.fromEntries(
    Object.entries(figures).map(([name, value]) => [
      name,
      typeof value === 'number' ? -value : negatedCounts(value as Counts),
    ]),
  ) as Figures;
}

/** One SQL expression that adds the new map of an insert to the kept one, key by key. A key that comes to zero goes. */
function mergedCounts(table: string, column: string): string {
  return `(SELECT COALESCE(jsonb_object_agg(COALESCE(kept.key, added.key),
      COALESCE(kept.value::numeric, 0) + COALESCE(added.value::numeric, 0))
      FILTER (WHERE COALESCE(kept.value::numeric, 0) + COALESCE(added.value::numeric, 0) <> 0), '{}'::jsonb)
    FROM jsonb_each_text(${table}.${column}) kept FULL JOIN jsonb_each_text(excluded.${column}) added ON kept.key = added.key)`;
}

interface Row {
  table: string;
  /** The columns the upsert finds the rows by, with their values: one entry for each row. */
  keys: Record<string, string | number | null>[];
  conflict: string;
  numbers: Record<string, number>;
  counts: Record<string, Counts>;
  /** Columns that are set by the insert and then changed by `update`, not added. */
  set?: Record<string, string | number>;
  update?: string[];
}

/** Inserts the rows in one statement, or adds what they carry to the rows with the same key. No row sends nothing. */
async function addRow(manager: EntityManager, row: Row): Promise<void> {
  if (row.keys.length === 0) return;
  const { table } = row;
  const numbers = Object.entries(row.numbers);
  const counts = Object.entries(row.counts);
  const set = Object.entries(row.set ?? {});
  const keyColumns = Object.keys(row.keys[0]);
  const columns = [
    ...keyColumns,
    ...numbers.map(([name]) => snake(name)),
    ...counts.map(([name]) => snake(name)),
    ...set.map(([name]) => name),
  ];
  const tuples = row.keys.map((_, index) => [
    ...keyColumns.map((name) => `:key${index}_${name}`),
    ...numbers.map(([name]) => `:number_${name}`),
    ...counts.map(([name]) => `CAST(:count_${name} AS jsonb)`),
    ...set.map(([name]) => `:set_${name}`),
  ]);
  const sums = [
    ...numbers.map(([name]) => `${snake(name)} = ${table}.${snake(name)} + excluded.${snake(name)}`),
    ...counts.map(([name]) => `${snake(name)} = ${mergedCounts(table, snake(name))}`),
    ...(row.update ?? []),
  ];
  const params = {
    ...Object.fromEntries(
      row.keys.flatMap((key, index) => Object.entries(key).map(([name, value]) => [`key${index}_${name}`, value])),
    ),
    ...Object.fromEntries(numbers.map(([name, value]) => [`number_${name}`, value])),
    ...Object.fromEntries(counts.map(([name, value]) => [`count_${name}`, JSON.stringify(value)])),
    ...Object.fromEntries(set.map(([name, value]) => [`set_${name}`, value])),
  };
  await write(
    manager,
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${tuples.map((tuple) => `(${tuple.join(', ')})`).join(', ')}
     ON CONFLICT ${row.conflict} ${sums.length === 0 ? 'DO NOTHING' : `DO UPDATE SET ${sums.join(', ')}`}`,
    params,
  );
}

function picked<Name extends string, Value>(figures: object, names: readonly Name[]): Record<string, Value> {
  const given = figures as Partial<Record<Name, Value>>;
  return Object.fromEntries(names.flatMap((name) => (given[name] === undefined ? [] : [[name, given[name]]])));
}

/** Adds figures to the row of the quarter that holds `at` and of a split, in the caller's transaction. */
export async function addToQuarter(
  manager: EntityManager,
  at: string,
  split: QuarterSplit,
  figures: QuarterFigures,
): Promise<void> {
  await addRow(manager, {
    table: 'figure_quarters',
    keys: [
      {
        at: quarterOf(at),
        backlog_id: split.backlogId,
        milestone_id: split.milestoneId,
        step: split.step,
        runtime: split.runtime,
        model: split.model,
        effort: split.effort,
      },
    ],
    conflict: '(at, backlog_id, milestone_id, step, runtime, model, effort)',
    numbers: picked<string, number>(figures, QUARTER_NUMBERS),
    counts: picked<string, Counts>(figures, QUARTER_COUNTS),
  });
  noteQuarter(manager, quarterOf(at));
}

/** The update that keeps the larger of the kept priciest epic and the one an insert carries. */
const KEEP_PRICIEST = (column: string): string => `${column} = CASE
  WHEN excluded.priciest_epic_key IS NOT NULL
    AND (figure_totals.priciest_epic_key IS NULL OR excluded.priciest_epic_usd > figure_totals.priciest_epic_usd)
  THEN excluded.${column} ELSE figure_totals.${column} END`;

/** Adds figures to the totals of every scope, in one statement and in the caller's transaction. */
export async function addToTotals(manager: EntityManager, scopes: string[], figures: TotalFigures): Promise<void> {
  const { priciestEpic } = figures;
  await addRow(manager, {
    table: 'figure_totals',
    keys: scopes.map((scope) => ({ scope })),
    conflict: '(scope)',
    numbers: picked<string, number>(figures, TOTAL_NUMBERS),
    counts: picked<string, Counts>(figures, ['returns', 'kinds']),
    set: priciestEpic ? { priciest_epic_usd: priciestEpic.usd, priciest_epic_key: priciestEpic.key } : undefined,
    update: priciestEpic ? [KEEP_PRICIEST('priciest_epic_usd'), KEEP_PRICIEST('priciest_epic_key')] : undefined,
  });
}

/** What an epic's row keeps of its subtasks: added to by the writers of their rows. */
export interface ParentFigures {
  usd: number;
  tokens: number;
  returns: number;
  activeMs: number;
}

/** Adds a subtask's figures to the kept totals of its parent run. */
export async function addToParent(manager: EntityManager, parentRunId: number, figures: ParentFigures): Promise<void> {
  await write(
    manager,
    `UPDATE runs SET subtasks_usd = subtasks_usd + :usd, subtasks_tokens = subtasks_tokens + :tokens,
       subtasks_returns = subtasks_returns + :returns, subtasks_active_ms = subtasks_active_ms + :activeMs
     WHERE id = :parentRunId`,
    { ...figures, parentRunId },
  );
}

/** Adds to what a chat has spent so far. */
export async function addChatSpend(manager: EntityManager, chatId: string, usd: number): Promise<void> {
  await write(
    manager,
    `INSERT INTO chat_spend (chat_id, usd) VALUES (:chatId, :usd)
     ON CONFLICT (chat_id) DO UPDATE SET usd = chat_spend.usd + excluded.usd`,
    { chatId, usd },
  );
}

/** The scope of a milestone's figures: the one key its writers add to and its readers read. */
export function milestoneScope(milestoneId: number): string {
  return `milestone:${milestoneId}`;
}

/** The scopes of a figure that belongs to a backlog, and to a milestone when it has one. */
export function scopesOf(backlogId: number, milestoneId: number | null): string[] {
  return ['all', `backlog:${backlogId}`, ...(milestoneId === null ? [] : [milestoneScope(milestoneId)])];
}

/** The split and the scopes of a run's figures: those of its top-level run, a subtask's included. */
interface RunScope {
  backlogId: number | null;
  milestoneId: number | null;
  scopes: string[];
}

/** The split and the scopes of the figures of a run whose top-level run has this backlog and milestone. */
export function scopeOfRun(backlogId: number | null, milestoneId: number | null): RunScope {
  if (backlogId === null) return { backlogId, milestoneId, scopes: ['all'] };
  const scopes = scopesOf(backlogId, milestoneId);
  return { backlogId, milestoneId, scopes: milestoneId === null ? [...scopes, `items:${backlogId}`] : scopes };
}

/**
 * The split and the scopes of a run's figures, read from its top-level run: `all`, its backlog and its milestone, or
 * `items:<backlogId>` for a task with a backlog and no milestone. A run of no backlog is in `all` only.
 */
export async function runScope(manager: EntityManager, runId: number): Promise<RunScope> {
  const [top] = await rows<{ backlogId: number | null; milestoneId: number | null }>(
    manager,
    `SELECT top.backlog_id AS "backlogId", top.milestone_id AS "milestoneId"
       FROM runs run JOIN runs top ON top.id = COALESCE(run.parent_run_id, run.id) WHERE run.id = :runId`,
    { runId },
  );
  return scopeOfRun(top?.backlogId ?? null, top?.milestoneId ?? null);
}

/** The scopes of a run row the caller holds: a top-level run gives them from the row, a subtask reads its top-level run. */
export async function scopeOfRow(
  manager: EntityManager,
  row: Pick<RunEntity, 'id' | 'parentRunId' | 'backlogId' | 'milestoneId'>,
): Promise<RunScope> {
  return row.parentRunId === null ? scopeOfRun(row.backlogId, row.milestoneId) : runScope(manager, row.id);
}

/** How a visit that ended on a provider limit is recorded. */
export const LIMIT_VISIT = { status: 'interrupted', killReason: ERROR_CODES.RUNTIME_LIMIT } as const;

/**
 * The agent work of a visit: one agent visit and its time when it ran an agent (it named a model, or took input tokens
 * or spent) and did not end on a provider limit, none for a step that ran only commands and none for a limited launch.
 * A quarter row adds the visits of every kind and their whole time, so this is decided per visit, by the one rule the
 * visit writer, the run take-back, the fill and the statistics share.
 */
export function agentWorkOf(stat: {
  model: string | null;
  tokensIn: number;
  usd: number;
  durationMs: number;
  status: string;
  killReason: string | null;
}): {
  agentVisits: number;
  agentMsOfAgents: number;
} {
  const ran = stat.model !== null || stat.tokensIn > 0 || stat.usd > 0;
  const limited = stat.status === LIMIT_VISIT.status && stat.killReason === LIMIT_VISIT.killReason;
  return ran && !limited
    ? { agentVisits: 1, agentMsOfAgents: stat.durationMs }
    : { agentVisits: 0, agentMsOfAgents: 0 };
}

/** The key of a visit's end in a quarter's `limits`: its status and kill reason. */
export function limitKey(status: string, killReason: string | null): string {
  return `${status}|${killReason ?? ''}`;
}

/**
 * What sent the work back: the loop counter. Returns of the checks step before it had its own counter were recorded under
 * implement with the reason `required checks failed`, and are of the kind `checks`.
 */
export function returnKindOf(loop: { counter: string; reason: string }): string {
  return loop.counter === 'implement' && loop.reason === 'required checks failed' ? 'checks' : loop.counter;
}

/**
 * What a return adds to its quarter: one return of its loop counter, one of its reason, one of each failed command of
 * a checks return, and for a pipeline return whether the checks had passed and the jobs that failed. The keys are raw:
 * the readers group them as they group the rows today.
 */
export function returnFigures(loop: { counter: string; reason: string; detail?: string | null }): QuarterFigures {
  const detail = readLoopDetail(loop.detail);
  const checks = returnKindOf(loop) === 'checks';
  const reasons: Counts = { [JSON.stringify([loop.counter, loop.reason])]: 1 };
  for (const command of checks ? (detail.commands ?? []) : []) {
    const key = JSON.stringify([loop.counter, loop.reason, command]);
    reasons[key] = (reasons[key] ?? 0) + 1;
  }
  const figures: QuarterFigures = { returns: { [loop.counter]: 1 }, reasons };
  if (loop.counter === 'pipeline') {
    const jobs: Counts = {};
    for (const job of detail.ciOnly ? (detail.jobs ?? []) : []) jobs[`job:${job}`] = (jobs[`job:${job}`] ?? 0) + 1;
    figures.ciReturns = { [detail.ciOnly ? 'only' : 'withChecks']: 1, ...jobs };
  }
  return figures;
}

/** The step a backlog planner's turn is counted under in a quarter row: a turn is no step of a run. */
export const PLANNER_STEP = 'Backlog planner';
