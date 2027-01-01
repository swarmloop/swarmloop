import { DataSource } from 'typeorm';
import { refreshSettledCounts } from '../history/kept-figures/units/settled-counts';
import { writeRunState } from '../history/run-state';
import { RunRepository } from '../history/runs/run.repository';
import { addFigureHistory, addRecordedHistory } from './recorded-routes.spec-helpers';
import { addDay, FEW, FIGURE_DAY, MANY, type FigureHistory } from './figure-history.spec-helpers';
import { buildScenario, type Scenario } from './live-pages-scenario.spec-helpers';
import { insertTask, storedQuietly } from './stored-tasks.spec-helpers';
import { storeRun } from './store-run.spec-helpers';
import type { TestApp } from './test-app';

/** How big a database the budget spec seeds: the same scenario on a small and on a large amount of history. */
export type BudgetSize = 'small' | 'large';

/** The run that holds the seeded visits and calls: a finished run no page of the spec reads, so its rows grow no answer. */
export const HISTORY_RUN = 'HIST-1';

/** The most messages the chat page lists, and the most events: a list with a fixed end, which the small database must fill as the large one does. */
const PAGE_ROWS = 100;

/** The visits and agent calls of the history run, by size. The large size is the 50,000 rows the plans are read on. */
const VISITS: Record<BudgetSize, number> = { small: 20, large: 50_000 };

const AT = '2026-10-01T10:00:00.000Z';

/** The visits of the history run and one agent call for each, written by two statements with `generate_series`. */
async function addVisits(app: TestApp, count: number): Promise<void> {
  const runs = app.app.get(RunRepository);
  const run = runs.newWaitingRun(HISTORY_RUN, null);
  writeRunState(run, { status: 'done', currentStep: 'done' });
  run.workspace = 'removed';
  await storeRun(runs, run);
  // What hears the stored run works it out before its rows are added, so it never reads the rows still being written.
  await app.settled();
  const source = app.app.get(DataSource);
  await source.query(
    `INSERT INTO step_stats (run_id, step, attempt, runtime, model, started_at, finished_at, duration_ms, status, usd, tokens_in, tokens_out, kept)
     SELECT $1, 'implement', 1, 'claude', 'claude-opus-5-5', $2::text, $2::text, 1000, 'done', 0.01, 100, 10, 1
     FROM generate_series(1, $3)`,
    [(await runs.findRun(HISTORY_RUN))!.id, AT, count],
  );
  await source.query(
    `INSERT INTO agent_exchanges (step_stat_id, model, started_at, finished_at, duration_ms, run_key, step, kind, kept)
     SELECT id, model, started_at, finished_at, duration_ms, $1, step, 'call', 1 FROM step_stats WHERE run_id = $2 AND finished_at IS NOT NULL`,
    [HISTORY_RUN, (await runs.findRun(HISTORY_RUN))!.id],
  );
}

/**
 * The rows the history run's visits leave in the other tables that grow with use: documents of the kinds a run writes, step events and their outputs, ended commands,
 * dependencies, waits, agent launches, check commands, CI jobs, flows, loop events, visit starts, pastes, flaky tests, resource samples and agent texts of the run, the checks reports,
 * server stalls and slow requests, the kept needs of other work, and ended decisions of a paused backlog of their own, one set-based insert each. The scenario's backlog and its planner stay as they are.
 */
async function addHistoryRows(app: TestApp, count: number): Promise<void> {
  const source = app.app.get(DataSource);
  const id = (await app.app.get(RunRepository).findRun(HISTORY_RUN))!.id;
  const [{ id: backlogId }] = await source.query<{ id: number }[]>(
    `INSERT INTO backlogs (name, owner, repositories, merge_mode, paused, created_at)
     VALUES ('history', 'person', '[]', 'ok', true, $1::text) RETURNING id`,
    [AT],
  );
  const series = 'FROM generate_series(1, $3::int) n';
  // For the statements that take no time: the count is their second value.
  const counted = 'FROM generate_series(1, $2::int) n';
  const statements: [string, unknown[]][] = [
    [
      `INSERT INTO documents (run_id, step_stat_id, kind, attempt, body, path, created_at)
       SELECT run_id, id, 'implement-notes', 1, 'notes', 'notes.md', $2::text FROM step_stats WHERE run_id = $1`,
      [id, AT],
    ],
    [
      `INSERT INTO documents (run_id, step_stat_id, kind, attempt, body, path, created_at)
       SELECT run_id, id, kind, 1, 'body', kind || '.md', $2::text
         FROM step_stats, unnest(ARRAY['plan', 'review', 'research']) AS kind WHERE run_id = $1`,
      [id, AT],
    ],
    [
      `INSERT INTO commands (id, run_id, type, payload, idempotency_key, state, created_at, updated_at)
       SELECT 'ended-' || n, $1, CASE WHEN n % 2 = 0 THEN 'stop' ELSE 'noop' END, '{}', 'ended-' || n,
              CASE WHEN n % 3 = 0 THEN 'failed' ELSE 'succeeded' END, $2::text, $2::text ${series}`,
      [id, AT, count],
    ],
    [
      `INSERT INTO step_events (run_id, attempt_id, step, seq, kind, payload, occurred_at, recorded_at)
       SELECT $1, 'attempt-history', 'implement', n, 'attempt.started', '{}', $2::text, $2::text ${series}`,
      [id, AT, count],
    ],
    [
      `INSERT INTO commands (id, run_id, type, payload, idempotency_key, state, created_at, updated_at)
       SELECT 'history-' || n, $1, 'noop', '{}', 'history-' || n, 'done', $2::text, $2::text ${series}`,
      [id, AT, count],
    ],
    [
      `INSERT INTO run_dependencies (run_id, depends_on_run_id, chained)
       SELECT $1, 1000000 + n, false FROM generate_series(1, $2::int) n`,
      [id, count],
    ],
    [
      `INSERT INTO run_waits (run_id, kind, code, started_at, ended_at)
       SELECT $1, 'person', NULL, $2::text, $2::text ${series}`,
      [id, AT, count],
    ],
    [
      `INSERT INTO agent_steps (owner_key, step, launches, updated_at)
       SELECT $1::text, 'history-' || n, 1, $2::text ${series}`,
      [HISTORY_RUN, AT, count],
    ],
    [
      `INSERT INTO agent_exchange_texts (id, request_text, response_text)
       SELECT id, 'request', 'response' FROM agent_exchanges WHERE run_key = $1`,
      [HISTORY_RUN],
    ],
    [
      `INSERT INTO resource_samples (step_stat_id, sampled_at, cpu_percent, rss_bytes)
       SELECT id, $2::text, 1, 1000 FROM step_stats WHERE run_id = $1`,
      [id, AT],
    ],
    [`INSERT INTO step_event_outputs (event_id, text) SELECT id, 'output' FROM step_events WHERE run_id = $1`, [id]],
    [
      `INSERT INTO check_commands (run_id, attempt_id, repo, command, command_index, status, skipped)
       SELECT $1, 'attempt-history', 'repo', 'history-' || n, n, 'passed', 0 ${counted}`,
      [id, count],
    ],
    [
      `INSERT INTO ci_jobs (run_id, repository, project, sha, pipeline_id, job_id, name, result, duration_ms, created_at)
       SELECT $1, 'repo', 'project', 'sha', n, n, 'job-' || n, 'passed', 1000, $2::text ${series}`,
      [id, AT, count],
    ],
    [`INSERT INTO flows (run_id, phases, created_at) SELECT $1, '[]', $2::text ${series}`, [id, AT, count]],
    [
      `INSERT INTO loop_events (run_id, counter, attempt, reason, created_at, kept)
       SELECT $1, 'review', n, 'history', $2::text, 1 ${series}`,
      [id, AT, count],
    ],
    [
      `INSERT INTO visit_starts (run_id, step, attempt_id, started_by, created_at)
       SELECT $1, 'implement', 'attempt-' || n, 'person', $2::text ${series}`,
      [id, AT, count],
    ],
    [
      `INSERT INTO pastes (run_key, url, body) SELECT $1::text, 'https://paste.invalid/' || n, 'history' ${counted}`,
      [HISTORY_RUN, count],
    ],
    [
      `INSERT INTO flaky_tests (run_id, project, repository, test, ref, failed_log, passed_log, created_at)
       SELECT $1::text, 'project', 'repo', 'test-' || n, 'main', 'failed', 'passed', $2::text ${series}`,
      [HISTORY_RUN, AT, count],
    ],
    [
      `INSERT INTO checks_reports (backlog_id, repository, event_key, report, created_at)
       SELECT $1, 'repo', 'history-' || n, '{}', $2::text ${series}`,
      [backlogId, AT, count],
    ],
    [
      `INSERT INTO server_stalls (started_at, duration_ms, kind, running_agents, running_checks, running_setups, cpu_percent, memory_bytes)
       SELECT $1::text, 1000, 'loop', 0, 0, 0, 1, 1000 ${counted}`,
      [AT, count],
    ],
    [
      `INSERT INTO slow_requests (route, count, total_ms, longest_ms, last_at)
       SELECT 'GET /history-' || n, 1, 1000, 1000, $1::text ${counted}`,
      [AT, count],
    ],
    [
      `INSERT INTO kept_needs (repository, kind, name, peaks, cpus, updated_at)
       SELECT 'budget-repo-' || n, (ARRAY['agent', 'setup', 'check', 'service'])[1 + n % 4], 'step-' || n,
              (SELECT jsonb_agg(1000000 + peak) FROM generate_series(1, 20) peak),
              (SELECT jsonb_agg(10 + peak) FROM generate_series(1, 20) peak), $1::text ${counted}`,
      [AT, count],
    ],
    [
      `INSERT INTO backlog_decisions (backlog_id, text, who, created_at, said_by, ended_at, end_reason)
       SELECT $1, 'history', 'person', $2::text, 'person', $2::text, 'history rows of the budget' FROM generate_series(1, $3::int) n`,
      [backlogId, AT, count],
    ],
  ];
  for (const [text, values] of statements) await source.query(text, values);
}

/**
 * What a live server's planner leaves in the scenario's backlog, which the backlog pass reads: turns that are done, the
 * merged tasks and the messages they took, the records of actions no turn takes, and the planner's own messages. Every
 * row is closed, so what the passes find open is the same on both sizes.
 */
async function addPlannerHistory(app: TestApp, scenario: Scenario, size: number): Promise<void> {
  // The chat page lists the last PAGE_ROWS messages and events: both sizes hold more than a page, so both read the same rows.
  const count = Math.max(size, PAGE_ROWS);
  const source = app.app.get(DataSource);
  const series = 'FROM generate_series(1, $3::int) n';
  const statements: [string, unknown[]][] = [
    [
      `INSERT INTO backlog_turns (backlog_id, turn_key, status, created_at)
       SELECT $1, 'history-turn-' || n, 'done', $2::text ${series}`,
      [scenario.backlogId, AT, count],
    ],
    [
      `INSERT INTO backlog_events (backlog_id, event_key, kind, facts, turn, created_at)
       SELECT $1, 'history-merged-' || n, 'task-merged', '{"slug":"history-' || n || '"}', 'history-turn-' || n, $2::text ${series}`,
      [scenario.backlogId, AT, count],
    ],
    [
      `INSERT INTO backlog_events (backlog_id, event_key, kind, facts, turn, created_at)
       SELECT $1, 'history-action-' || n, 'action', '{}', NULL, $2::text ${series}`,
      [scenario.backlogId, AT, count],
    ],
    [
      `INSERT INTO backlog_messages (backlog_id, message_key, author, text, turn, created_at)
       SELECT $1, 'history-person-' || n, 'person', 'history', 'history-turn-' || n, $2::text ${series}`,
      [scenario.backlogId, AT, count],
    ],
    [
      `INSERT INTO backlog_messages (backlog_id, message_key, author, text, turn, created_at)
       SELECT $1, 'history-planner-' || n, 'planner', 'history', 'history-turn-' || n, $2::text ${series}`,
      [scenario.backlogId, AT, count],
    ],
    // The rows above skip the writer that keeps the message total, so the total is set from the messages the backlog holds.
    [
      `INSERT INTO backlog_message_totals (backlog_id, total)
       SELECT backlog_id, COUNT(*) FROM backlog_messages WHERE backlog_id = $1 GROUP BY backlog_id
       ON CONFLICT (backlog_id) DO UPDATE SET total = EXCLUDED.total`,
      [scenario.backlogId],
    ],
  ];
  for (const [text, values] of statements) await source.query(text, values);
}

/** The runs of the tasks the figure history adds: finished history, so their folders and heavy rows are freed as housekeeping leaves them. */
async function settleHistoryRuns(app: TestApp): Promise<void> {
  await app.app
    .get(DataSource)
    .query(`UPDATE runs SET workspace = 'removed', files_removed_at = $1::text WHERE key ~ '^PROJ-[12][0-9]{3}$'`, [
      AT,
    ]);
}

/** The scenario's own tasks: one accepted, three active and one proposed. */
const SCENARIO_TASKS = 5;
/** The first run key of the tasks the history adds to the scenario's own. */
const FIRST_KEY = 1000;
const DAY_MS = 24 * 3_600_000;

/**
 * Copies the rows of `table` that `template` selects, `count` times, in one statement: every column but the id is
 * taken from the template row, except those `changes` gives an expression of the copy's number `n`.
 */
async function copyRows(
  source: DataSource,
  table: string,
  template: string,
  changes: Record<string, string>,
  count: number,
): Promise<void> {
  if (count <= 0) return;
  const columns = (
    await source.query<{ column_name: string }[]>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND column_name <> 'id' ORDER BY ordinal_position`,
      [table],
    )
  ).map((column) => column.column_name);
  await source.query(
    `INSERT INTO ${table} (${columns.map((column) => `"${column}"`).join(', ')})
     SELECT ${columns.map((column) => changes[column] ?? `t."${column}"`).join(', ')}
     FROM ${table} t, generate_series(1, $1::int) n WHERE ${template}`,
    [count],
  );
}

/** A kind of settled task the history adds to the accepted milestone: its slug, the first run key and how the run ended. */
interface SettledKind {
  kind: 'merged' | 'skipped';
  firstKey: number;
}

const MERGED: SettledKind = { kind: 'merged', firstKey: FIRST_KEY };
/** The skipped tasks keep keys of their own, so the merged ones stay the keys the runs of the history are settled by. */
const SKIPPED: SettledKind = { kind: 'skipped', firstKey: 2000 };

/** The tasks of one kind the accepted milestone is short of: one by the writers, and the others copied from its row in one statement. */
async function addSettledTasks(app: TestApp, scenario: Scenario, count: number, one: SettledKind): Promise<void> {
  const { kind, firstKey } = one;
  await storedQuietly(app, () =>
    insertTask(app, {
      backlogId: scenario.backlogId,
      milestoneId: scenario.acceptedMilestoneId,
      slug: `${kind}-0`,
      key: `PROJ-${firstKey}`,
      position: 2,
      kind,
    }),
  );
  await copyRows(
    app.app.get(DataSource),
    'runs',
    `t.key = 'PROJ-${firstKey}'`,
    {
      key: `'PROJ-' || (${firstKey} + n)`,
      task_id: `'${kind}-' || n`,
      position: 't.position + n',
      title: `'Task ${kind}-' || n`,
      prompt: `'Do ${kind}-' || n`,
      files: `'["src/${kind}-' || n || '.ts"]'`,
    },
    count - 1,
  );
}

/** The quarter rows of the past days: the first day by the writers, the others copied from its rows one day back each, in one statement. */
async function addFigureDays(app: TestApp, scenario: Scenario, days: number): Promise<void> {
  if (days <= 0) return;
  const first = new Date(Date.parse(FIGURE_DAY.slice(0, 10)) - DAY_MS).toISOString().slice(0, 10);
  const source = app.app.get(DataSource);
  await source.transaction((manager) => addDay(scenario, manager, first));
  await copyRows(
    source,
    'figure_quarters',
    `t.at LIKE '${first}T%'`,
    { at: `to_char((t.at::timestamptz - n * interval '1 day') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` },
    days - 1,
  );
}

/** The scenario's backlog grown to the tasks and past days of figures of the size, with a few set-based statements. The clock stands on FIGURE_DAY. */
async function buildHistory(app: TestApp, size: FigureHistory): Promise<Scenario> {
  app.clock.advance(Date.parse(FIGURE_DAY) - app.clock.now());
  const scenario = await buildScenario(app);
  await addSettledTasks(app, scenario, Math.max(1, size.tasks - SCENARIO_TASKS), MERGED);
  await addSettledTasks(app, scenario, Math.max(1, size.tasks - SCENARIO_TASKS), SKIPPED);
  await app.app.get(DataSource).transaction((manager) => refreshSettledCounts(manager));
  await addFigureDays(app, scenario, size.days);
  await app.settled();
  return scenario;
}

/**
 * The recorded scenario and the figure history on a backlog of the size, and the history run with its visits and calls.
 * Every table that grows with use holds many rows on the large size and a few on the small one, and the scenario's own
 * runs, the pages' answers, are the same on both.
 */
export async function seedBudgetDatabase(
  app: TestApp,
  size: BudgetSize,
): Promise<{ scenario: Scenario; calls: Record<string, number[]> }> {
  const scenario = await buildHistory(app, size === 'small' ? FEW : MANY);
  await settleHistoryRuns(app);
  const calls = await addRecordedHistory(app);
  await addFigureHistory(app, scenario);
  await addVisits(app, VISITS[size]);
  await addHistoryRows(app, VISITS[size]);
  await addPlannerHistory(app, scenario, VISITS[size]);
  await app.settled();
  // A database that has run for a while has been vacuumed and has its statistics (the server does both on its own): the plans the proof reads are those it plans with.
  await app.app.get(DataSource).query('VACUUM (ANALYZE)');
  return { scenario, calls };
}
