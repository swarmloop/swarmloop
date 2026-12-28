import { DataSource } from 'typeorm';
import type { TestApp } from './test-app';
import { BACKLOG, DONE_RUN, EPIC, FAILED_RUN, RUNNING_RUN, SUBTASK } from './live-pages-scenario.spec-helpers';
import { WAITING_RUN } from './recorded-routes.spec-helpers';

const TZ = -60;

/**
 * The request each GET route of the app is read with, by its route pattern: the data of the scenario the budget spec
 * seeds. A route with no entry here fails the spec, so a new route is given its data when it is made.
 */
export function requestsOf(ids: { call: number }): Record<string, string> {
  return {
    '/health': '/health',
    '/runs': '/runs?part=all&q=',
    '/runs/:key': `/runs/${WAITING_RUN}`,
    '/runs/:key/events': `/runs/${RUNNING_RUN}/events`,
    '/runs/:key/steps/:step': `/runs/${FAILED_RUN}/steps/implement`,
    '/runs/:key/steps/:step/log': `/runs/${RUNNING_RUN}/steps/implement/log`,
    '/runs/:key/steps/:step/transcript': `/runs/${RUNNING_RUN}/steps/implement/transcript`,
    '/runs/:key/calls/:id/texts': `/runs/${DONE_RUN}/calls/${ids.call}/texts`,
    '/runs/:key/conversation': `/runs/${EPIC}/conversation`,
    '/runs/:key/brief': `/runs/${SUBTASK}/brief`,
    '/runs/:key/documents/:kind': `/runs/${EPIC}/documents/requirements`,
    '/runs/:key/files': `/runs/${DONE_RUN}/files`,
    '/runs/:key/check-files/:attempt/:repo/:index/archive': `/runs/${DONE_RUN}/check-files/none/demo/0/archive`,
    '/files/:owner/:folder/*name': '/files/none/none/none.txt',
    '/readiness': '/readiness',
    '/overview': `/overview?tz=${TZ}`,
    '/backlogs': '/backlogs',
    '/backlogs/:name': `/backlogs/${BACKLOG}`,
    '/backlogs/:name/tasks/:slug': `/backlogs/${BACKLOG}/tasks/working`,
    '/backlogs/:name/task-names': `/backlogs/${BACKLOG}/task-names`,
    '/backlogs/:name/decisions': `/backlogs/${BACKLOG}/decisions`,
    '/backlogs/:name/tasks/:slug/subtasks': `/backlogs/${BACKLOG}/tasks/epic/subtasks`,
    '/backlogs/:name/messages': `/backlogs/${BACKLOG}/messages`,
    '/stats': `/stats?range=all&tz=${TZ}`,
    '/stats/runs': `/stats/runs?range=all&all=true&tz=${TZ}`,
    '/backlog-figures': `/backlog-figures?tz=${TZ}`,
    '/commands/:id': '/commands/none',
    '/checkouts': '/checkouts',
    '/checkouts/projects': '/checkouts/projects',
    '/checkouts/remote': '/checkouts/remote',
    '/repositories/:name/main': '/repositories/demo/main',
    '/settings': '/settings',
    '/auth/first-run': '/auth/first-run',
    '/auth/github/manifest': '/auth/github/manifest',
    '/auth/github/owner': '/auth/github/owner',
    '/auth/github/install': '/auth/github/install',
    '/auth/github/created': '/auth/github/created',
    '/auth/providers': '/auth/providers',
    '/auth/me': '/auth/me',
    '/auth/:provider/login': '/auth/gitlab/login',
    '/auth/:provider/callback': '/auth/gitlab/callback',
    '/connections': '/connections',
    '/connections/integrations': '/connections/integrations',
    '/connections/integrations/:id/sign-in/:session': '/connections/integrations/none/sign-in/none',
    '/tokens': '/tokens',
    '/tokens/current': '/tokens/current',
    '/people': '/people',
  };
}

/** The query each watched read of the live socket starts with, by its name. */
export function watchQueriesOf(transcript: { attempt: string }): Record<string, unknown> {
  return {
    remote: {},
    signIn: { id: 'none', session: 'none' },
    readiness: {},
    figures: { tz: TZ },
    checks: { backlog: BACKLOG, tz: TZ },
    step: { key: FAILED_RUN, step: 'implement' },
    conversation: EPIC,
    brief: SUBTASK,
    runs: { part: 'all', q: '' },
    transcript: { key: RUNNING_RUN, step: 'implement', attempt: transcript.attempt },
  };
}

/** The run whose stop is the status change the spec counts. */
export const STOPPED_RUN = WAITING_RUN;
export const OVERVIEW_TZ = TZ;

const HOUR = 60 * 60 * 1000;
const TUNING_HOURS_AGO = 20 * 24;

/**
 * What the Checks and CI page reads over the last week of the scenario's backlog, the same on both sizes: two runs done
 * lately with a check command and a CI job each, and a merged task that tunes checks twenty days ago with a run after it. Their commands and jobs are of a repository the backlog does not
 * publish, so no checks report pass has anything to read.
 */
export async function seedChecksHistory(app: TestApp): Promise<void> {
  const data = app.app.get(DataSource);
  const [{ id }] = await data.query<{ id: number }[]>('SELECT id FROM backlogs WHERE name = $1', [BACKLOG]);
  const now = app.clock.now();
  const at = (hoursAgo: number) => new Date(now - hoursAgo * HOUR).toISOString();
  const merged = JSON.stringify({ merged: { demo: { sha: 'abc', by: null, at: at(2), url: null } } });
  const insert = async (key: string, doneAt: string, tuning: boolean): Promise<number> => {
    const [row] = await data.query<{ id: number }[]>(
      `INSERT INTO runs (key, status, state, done_at, current_step, runtime, code_host, created_at, updated_at, backlog_id,
                         checks_ms, ci_ms, task_status, tunes_checks, merge_outcome)
       VALUES ($1, 'done', 'done', $2::text, 'pipeline', 'claude', '', $2::text, $2::text, $3, 120000, 300000, $4, $5, $6) RETURNING id`,
      [key, doneAt, id, 'merged', tuning ? 'demo' : null, merged],
    );
    return row.id;
  };
  const runIds = [await insert('CHECKS-BEFORE', at(3), false), await insert('CHECKS-AFTER', at(1), false)];
  // The tuning merged weeks ago, among the runs of its own day: a window is read by its time and not by the history between.
  await insert('CHECKS-TUNING', at(TUNING_HOURS_AGO), true);
  await insert('CHECKS-TUNED', at(TUNING_HOURS_AGO - 1), false);
  for (const runId of runIds) {
    await data.query(
      `INSERT INTO check_commands (run_id, attempt_id, repo, command, name, command_index, status, skipped, exit_code,
                                   queued_at, started_at, ended_at)
       VALUES ($1, 'budget', 'web', 'npm test', 'test', 0, 'passed', 0, 0, $2, $3, $4)`,
      [runId, at(5), at(5 - 1 / 120), at(5 - 1 / 40)],
    );
    await data.query(
      `INSERT INTO ci_jobs (run_id, repository, project, sha, pipeline_id, job_id, name, result, duration_ms, created_at)
       VALUES ($1, 'web', 'org/web', 'abc', 7, $1, 'test', 'success', 120000, $2)`,
      [runId, at(5)],
    );
  }
  // The rows are there before the statistics the plans are made with, as the budget seed's own are.
  await data.query('VACUUM (ANALYZE)');
}
