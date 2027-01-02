import './resolve-hook.ts';
import { createServer, type Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import type { MeView } from '@contract/api';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import type { BacklogChatView } from '@contract/backlog/chat';
import type { RepositoryMainView } from '@contract/views/repository-main';
import type { ReadinessView } from '@contract/views/readiness';
import type { StatsRangeWord } from '@contract/views/stats';
import type * as RunFixtures from './fixtures/run-fixtures';
import type * as RunSteps from './fixtures/run-steps';

const DEFAULT_PORT = 3922;
const LOCALHOST = '127.0.0.1';
const CHANGED_AT = '2026-01-01T00:00:00.000Z';

const READINESS: ReadinessView = {
  changedAt: CHANGED_AT,
  items: (
    ['docker', 'arch', 'images', 'disk', 'paths', 'ports', 'model-credential', 'code-host-token', 'stalls'] as const
  ).map((id) => ({ id, status: 'ok', line: `${id} is ready`, short: 'ok', action: 'Nothing to do.' })),
};

const ME: MeView = {
  user: 'fixture',
  provider: 'fixture',
  avatarUrl: null,
  version: 'ae0a069',
  sourceUrl: 'https://source.example/swarmloop',
};

async function buildFixtures() {
  const [overview, picture, runs, { listedRuns }, stats] = await Promise.all([
    import('./fixtures/overview-fixtures'),
    import('./fixtures/overview-picture'),
    import('./fixtures/runs-page'),
    import('./fixtures/listed-runs'),
    import('./fixtures/stats-answers'),
  ]);
  const rows = [
    overview.workingRun('run-working'),
    overview.questionRun('run-question'),
    overview.mergedRun('run-merged'),
  ];
  return { overview, picture, runs, rows, listed: listedRuns(), stats };
}

let built: ReturnType<typeof buildFixtures> | undefined;

/** The fixtures of the overview and runs pages, built once per process: no answer changes them. */
function fixtures(): ReturnType<typeof buildFixtures> {
  built ??= buildFixtures();
  return built;
}

export interface Answer {
  status: number;
  body: unknown;
  /** Headers that replace the ones the body's type gives. */
  headers?: Record<string, string>;
}

/** Loads the fixtures of every page, so that the answers after it do not wait for a module to load. */
async function loadAllFixtures(): Promise<void> {
  await Promise.all([
    fixtures(),
    import('./fixtures/backlog-fixtures'),
    import('./fixtures/run-fixtures'),
    import('./fixtures/run-steps'),
    import('./fixtures/picture-run'),
    import('./fixtures/epic-fixtures'),
    import('./fixtures/settings-fixtures'),
  ]);
}

const NOT_FOUND = (pathname: string): Answer => ({
  status: 404,
  body: { message: `No fixture answer for ${pathname}` },
});

const ok = (body: unknown): Answer => ({ status: 200, body });

type Fixtures = Awaited<ReturnType<typeof fixtures>>;

/** The range a `stats` request names; the default range when it names none. */
function rangeOf(search: URLSearchParams): StatsRangeWord {
  return (search.get('range') ?? '30d') as StatsRangeWord;
}

function runsAnswer(runs: Fixtures['runs'], listed: Fixtures['listed'], search: URLSearchParams): Answer {
  return ok(runs.runsPage(listed, runs.queryOf(search)));
}

function overviewAnswer(
  pathname: string,
  search: URLSearchParams,
  { overview, picture, runs, rows, listed, stats }: Fixtures,
): Answer | undefined {
  switch (pathname) {
    case '/runs':
      return runsAnswer(runs, listed, search);
    case '/stats':
      return ok(stats.statsPageOf(rangeOf(search)));
    case '/stats/runs':
      return ok(stats.statsRowsAnswer(search));
    case '/overview':
      return ok(picture.overviewPictureView());
    case `/runs/${rows[2].key}`:
      return ok(overview.returnsFlow(rows[2].key, []));
    case '/readiness':
      return ok(READINESS);
    case '/auth/me':
      return ok(ME);
    default:
      return undefined;
  }
}

/** The backlogs of a test that deletes a milestone, by name, with the numbers deleted from each; a backlog is known once it was read. */
const droppedFrom = new Map<string, number[]>();

/** The figures of the listed backlogs, the picture's two, and those of the backlogs a test deletes milestones from. */
async function backlogFiguresNow(): Promise<unknown> {
  const [backlog, picture, figures, { PICTURE_BACKLOG }] = await Promise.all([
    import('./fixtures/backlog-fixtures'),
    import('./fixtures/backlog-picture'),
    import('./fixtures/backlog-figures-fixtures'),
    import('./fixtures/overview-picture'),
  ]);
  const view = figures.backlogFiguresFor(['swarmloop', ...backlog.LISTED_BACKLOG_NAMES]);
  const [board, ...rest] = view.backlogs;
  if (board === undefined) return view;
  const shown = [PICTURE_BACKLOG, board.backlog].map((name) => picture.pictureFigures(board, name));
  const dropped = [...droppedFrom].map(([name, gone]) => figures.dropFigures(name, gone));
  return { ...view, backlogs: [...shown, ...rest, ...dropped] };
}

const DROP_PATH = /^\/backlogs\/(drop-[\w-]+)(\/messages|\/task-names|\/decisions|\/milestones\/(\d+))?$/;

/**
 * A backlog named `drop-…` belongs to one test: it opens with two milestones, and the delete of one answers as the
 * server does, with the part it changed, and tells every open page through the socket.
 */
async function dropAnswer(pathname: string, method: string, word: string | null): Promise<Answer | undefined> {
  const match = DROP_PATH.exec(pathname);
  if (match === null) return undefined;
  const [, name, rest, number] = match;
  const backlog = await import('./fixtures/backlog-fixtures');
  const gone = droppedFrom.get(name) ?? [];
  droppedFrom.set(name, gone);
  if (method === 'DELETE' && number !== undefined) {
    const part = backlog.droppedMilestonePart(name, Number(number));
    droppedFrom.set(name, [...gone, Number(number)]);
    const { broadcast, broadcastFigures } = await import('./fixture-socket.ts');
    broadcast('backlog', { backlog: name, items: part });
    broadcastFigures((await backlogFiguresNow()) as BacklogFiguresView);
    return ok(part);
  }
  if (method !== 'GET' || number !== undefined) return undefined;
  const view = backlog.dropMilestoneBacklog(name, gone);
  if (rest === '/messages') return ok(backlog.chatOf(view));
  if (rest === '/task-names') return ok(backlog.taskNamesOf(view));
  return ok(rest === '/decisions' ? [] : backlog.shownBacklog(view, word));
}

async function backlogAnswer(pathname: string, searchParams: URLSearchParams): Promise<Answer | undefined> {
  const [backlog, picture, { PICTURE_BACKLOG }] = await Promise.all([
    import('./fixtures/backlog-fixtures'),
    import('./fixtures/backlog-picture'),
    import('./fixtures/overview-picture'),
  ]);
  const word = searchParams.get('milestone');
  const pictured = new RegExp(`^/backlogs/(swarmloop|${PICTURE_BACKLOG})(/messages|/task-names)?$`).exec(pathname);
  if (pictured !== null) {
    const view = picture.pictureBacklog(pictured[1]);
    if (pictured[2] === '/messages') return ok(backlog.chatOf(view));
    return ok(pictured[2] === undefined ? backlog.shownBacklog(view, word) : backlog.taskNamesOf(view));
  }
  switch (pathname) {
    case '/backlogs':
      return ok(
        [
          picture.pictureBacklog(PICTURE_BACKLOG),
          backlog.boardBacklog(),
          ...backlog.LISTED_BACKLOG_NAMES.map((name) => backlog.listedBacklog(name)),
        ].map((view) => ({ ...backlog.summaryOf(view), lastMessageAt: newestMessageAt(backlog.chatOf(view)) })),
      );
    case '/backlog-figures':
      return ok(await backlogFiguresNow());
    default:
      return (
        openedAnswer(pathname, {
          ...backlog,
          mergedEpicSlug: backlog.MERGED_EPIC_SLUG,
          pictureBacklog: PICTURE_BACKLOG,
        }) ??
        listedBacklogAnswer(pathname, word, backlog) ??
        repositoryAnswer(pathname)
      );
  }
}

/** What opens on the board's backlog page: a task's description, the decisions and a task's subtask lines. */
interface OpenedReads {
  boardDecisions: () => unknown;
  boardTaskDetail: (slug: string) => unknown;
  boardSubtaskLines: () => unknown;
  mergedSubtaskLines: () => unknown;
  mergedEpicSlug: string;
  pictureBacklog: string;
}

function openedAnswer(pathname: string, backlog: OpenedReads): Answer | undefined {
  const match = new RegExp(
    `^/backlogs/(?:swarmloop|${backlog.pictureBacklog})/(?:decisions|tasks/([^/]+)(/subtasks)?)$`,
  ).exec(pathname);
  if (match === null) return undefined;
  if (match[1] === undefined) return ok(backlog.boardDecisions());
  if (match[2] === undefined) return ok(backlog.boardTaskDetail(match[1]));
  return ok(match[1] === backlog.mergedEpicSlug ? backlog.mergedSubtaskLines() : backlog.boardSubtaskLines());
}

/** When the newest message of a chat was written, as the list gives it for the header's dot. */
function newestMessageAt(chat: BacklogChatView): string | null {
  return chat.messages.reduce<string | null>(
    (newest, message) => (newest === null || message.createdAt > newest ? message.createdAt : newest),
    null,
  );
}

/** The reads of a listed backlog: it opens like the board's. */
interface ListedReads {
  LISTED_BACKLOG_NAMES: string[];
  listedBacklog: (name: string) => BacklogView;
  shownBacklog: (view: BacklogView, word: string | null) => BacklogView;
  taskNamesOf: (view: BacklogView) => unknown;
  chatOf: (view: BacklogView) => BacklogChatView;
  boardDecisions: () => unknown;
}

/** A listed backlog opens like the board's: its page, its chat, its task names and the decisions the board has. */
function listedBacklogAnswer(pathname: string, word: string | null, reads: ListedReads): Answer | undefined {
  const match = /^\/backlogs\/([^/]+)(\/messages|\/decisions|\/task-names)?$/.exec(pathname);
  const name = match === null ? undefined : reads.LISTED_BACKLOG_NAMES.find((one) => one === match[1]);
  if (match === null || name === undefined) return undefined;
  const view = reads.listedBacklog(name);
  switch (match[2]) {
    case undefined:
      return ok(reads.shownBacklog(view, word));
    case '/messages':
      return ok(reads.chatOf(view));
    case '/task-names':
      return ok(reads.taskNamesOf(view));
    default:
      return ok(reads.boardDecisions());
  }
}

/** The default branch of a repository of the board, as the board header asks: green. */
function repositoryAnswer(pathname: string): Answer | undefined {
  const match = /^\/repositories\/([^/]+)\/main$/.exec(pathname);
  if (match === null) return undefined;
  const main: RepositoryMainView = {
    repository: decodeURIComponent(match[1]),
    branch: 'main',
    state: 'green',
    head: 'a1b2c3d',
    failingJobs: [],
    durationMs: 90_000,
    url: null,
  };
  return ok(main);
}

async function runAnswer(pathname: string, search: URLSearchParams): Promise<Answer | undefined> {
  const run = await import('./fixtures/run-fixtures');
  const steps = await import('./fixtures/run-steps');
  const epic = await import('./fixtures/epic-fixtures');
  const report = await import('./fixtures/report-fixture');
  const pictures = await import('./fixtures/picture-run');
  const key = [
    run.RUN_KEY,
    report.REPORT_RUN_KEY,
    epic.EPIC_KEY,
    pictures.PICTURE_RUN_KEY,
    ...run.LISTED_RUN_KEYS,
    ...run.ACTIVE_RUN_KEYS,
    ...run.STATE_RUN_KEYS,
  ].find((one) =>
    [`/runs/${one}`, `/files/${one}`].some((base) => pathname === base || pathname.startsWith(`${base}/`)),
  );
  if (key === undefined) return undefined;
  const own = key === pictures.PICTURE_RUN_KEY ? pictures.pictureAnswer(pathname) : undefined;
  if (own !== undefined) return own;
  const prefix = `/runs/${key}`;
  if (pathname === prefix) return ok(key === epic.EPIC_KEY ? epic.epicFlow(key) : run.runFlow(key));
  if (pathname === `${prefix}/events`) return ok(steps.runEvents(search.get('step')));
  if (pathname === `${prefix}/files`) return ok(run.runFiles());
  const kept =
    key === run.RUN_KEY || key === report.REPORT_RUN_KEY
      ? report.reportAnswer(key, pathname, run.RUN_IMAGE)
      : undefined;
  if (kept !== undefined) return kept;
  if (pathname.startsWith(`/files/${key}/`) && pathname.endsWith('.png')) return ok(run.RUN_IMAGE);
  if (pathname === `${prefix}/conversation`) return ok(run.runConversation());
  if (pathname === `${prefix}/brief`) return ok(key === epic.EPIC_KEY ? epic.epicBrief(key) : run.runBrief(key));
  const stored = new RegExp(`^/runs/${key}/documents/([^/]+)$`).exec(pathname);
  if (stored !== null) {
    const document = run.runDocument(decodeURIComponent(stored[1]));
    return document === undefined ? undefined : ok(document);
  }
  return stepAnswer(key, pathname, run, steps);
}

/** The answer of a step route of a run: its view, its log or its transcript. */
function stepAnswer(
  key: string,
  pathname: string,
  run: typeof RunFixtures,
  steps: typeof RunSteps,
): Answer | undefined {
  const step = new RegExp(`^/runs/${key}/steps/([^/]+)(/log|/transcript)?$`).exec(pathname);
  if (step === null) return undefined;
  const name = decodeURIComponent(step[1]);
  const holds = run.STATE_RUN_KEYS.includes(key) && run.runFlow(key).currentStep === name;
  const view = holds ? steps.stateStep(key, name, run.stateAttempts(key)) : steps.runStep(name);
  if (view === undefined) return undefined;
  if (step[2] === '/transcript') return ok({ events: [], before: null });
  return ok(step[2] === undefined ? view : steps.runLog(name));
}

async function settingsAnswer(pathname: string): Promise<Answer | undefined> {
  if (pathname === '/tokens') return ok((await import('./fixtures/settings-fixtures')).tokensView());
  if (pathname !== '/settings') return undefined;
  return ok((await import('./fixtures/settings-fixtures')).settingsView());
}

/**
 * What the dashboard's Overview, Backlogs, run and Settings pages call on load, answered from the dashboard test
 * fixtures; any other path is a 404.
 */
export async function answer(url: string, method = 'GET'): Promise<Answer> {
  const { pathname, searchParams } = new URL(url, 'http://fixture.test');
  const dropped = await dropAnswer(pathname, method, searchParams.get('milestone'));
  if (dropped !== undefined) return dropped;
  // A write to a backlog answers with the part it changed, as the server does; the fixtures change nothing.
  if (method !== 'GET' && /^\/backlogs(\/|$)/.test(pathname)) {
    return ok((await import('./fixtures/backlog-fixtures')).itemsPart());
  }
  return (
    overviewAnswer(pathname, searchParams, await fixtures()) ??
    (await backlogAnswer(pathname, searchParams)) ??
    (await runAnswer(pathname, searchParams)) ??
    (await settingsAnswer(pathname)) ??
    NOT_FOUND(pathname)
  );
}

function contentTypeOf(body: unknown): string {
  if (Buffer.isBuffer(body)) return 'image/png';
  return typeof body === 'string' ? 'text/plain' : 'application/json';
}

/** Serves the answers and the live socket; returns the server so that its caller can close it. */
export function start(port: number = DEFAULT_PORT, host: string = LOCALHOST): Server {
  const server = createServer((request, response) => {
    answer(request.url ?? '/', request.method).then(
      ({ status, body, headers }) => {
        const type = contentTypeOf(body);
        response.writeHead(status, { 'Content-Type': type, ...headers });
        response.end(type === 'application/json' ? JSON.stringify(body) : (body as string | Buffer));
      },
      () => {
        response.writeHead(500, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ message: 'The fixture API failed' }));
      },
    );
  });
  // The socket loads its fixtures by paths that only the resolve hook understands, so it loads after the hook is registered.
  // The server listens only when every page's fixtures are loaded, so the first request of a page is not slower than the next.
  void Promise.all([import('./fixture-socket.ts'), loadAllFixtures()]).then(([{ attachSocket }]) => {
    attachSocket(server);
    server.listen(port, host);
  });
  return server;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start(Number(process.argv[2] ?? DEFAULT_PORT), process.argv[3]);
}
