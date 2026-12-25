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
    '/overview': `/overview?range=all&tz=${TZ}`,
    '/overview/done': '/overview/done',
    '/backlogs': '/backlogs',
    '/backlogs/:name': `/backlogs/${BACKLOG}`,
    '/backlogs/:name/tasks/:slug': `/backlogs/${BACKLOG}/tasks/working`,
    '/backlogs/:name/task-names': `/backlogs/${BACKLOG}/task-names`,
    '/backlogs/:name/decisions': `/backlogs/${BACKLOG}/decisions`,
    '/backlogs/:name/tasks/:slug/subtasks': `/backlogs/${BACKLOG}/tasks/epic/subtasks`,
    '/backlogs/:name/messages': `/backlogs/${BACKLOG}/messages`,
    '/stats': `/stats?days=0&tz=${TZ}`,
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
