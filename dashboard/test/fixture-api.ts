import { createServer, type Server } from 'node:http';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { MeView } from '@contract/api';
import type { ReadinessView } from '@contract/views/readiness';
import { attachSocket } from './fixture-socket.ts';

const DEFAULT_PORT = 3922;
const LOCALHOST = '127.0.0.1';
const CHECKED_AT = '2026-01-01T00:00:00.000Z';

/** Plain node with type stripping loads neither `@contract/*` nor a relative path without its extension; vitest loads both on its own. */
const RESOLVE_HOOK = `
let contract;
export function initialize(data) { contract = data.contract; }
export function resolve(specifier, context, next) {
  if (specifier.startsWith('@contract/')) {
    return next(new URL(specifier.slice('@contract/'.length) + '.ts', contract).href, context);
  }
  if (/^\\.\\.?\\//.test(specifier) && !/\\.(?:[cm]?[jt]sx?|json)$/.test(specifier)) {
    return next(specifier + '.ts', context);
  }
  return next(specifier, context);
}
`;

const READINESS: ReadinessView = {
  checkedAt: CHECKED_AT,
  items: (
    ['docker', 'arch', 'images', 'disk', 'paths', 'ports', 'model-credential', 'code-host-token', 'stalls'] as const
  ).map((id) => ({ id, status: 'ok', line: `${id} is ready`, short: 'ok', action: 'Nothing to do.' })),
};

const ME: MeView = { user: 'fixture', provider: 'fixture', avatarUrl: null, version: 'dev', sourceUrl: null };

let hooked = false;

async function fixtures() {
  if (!hooked) {
    register(`data:text/javascript,${encodeURIComponent(RESOLVE_HOOK)}`, {
      parentURL: import.meta.url,
      data: { contract: new URL('../../server/src/contract/', import.meta.url).href },
    });
    hooked = true;
  }
  const [overview, runs, base] = await Promise.all([
    import('./overview-fixtures'),
    import('./runs-page'),
    import('./fixtures'),
  ]);
  const rows = [
    overview.workingRun('run-working'),
    overview.questionRun('run-question'),
    overview.mergedRun('run-merged'),
  ];
  return { overview, runs, base, rows };
}

export interface Answer {
  status: number;
  body: unknown;
}

/** What the dashboard's Overview calls on load, answered from the dashboard test fixtures; any other path is a 404. */
export async function answer(url: string): Promise<Answer> {
  const { pathname } = new URL(url, 'http://fixture.test');
  const { overview, runs, base, rows } = await fixtures();
  switch (pathname) {
    case '/runs':
      return { status: 200, body: runs.runsPage(rows, { part: 'active' }) };
    case '/stats':
      return { status: 200, body: base.statsView() };
    case '/backlogs':
      return { status: 200, body: [] };
    case '/overview':
      return { status: 200, body: overview.overviewView() };
    case '/overview/done':
      return { status: 200, body: overview.doneItemsOf(rows) };
    case '/readiness':
      return { status: 200, body: READINESS };
    case '/auth/me':
      return { status: 200, body: ME };
    default:
      return { status: 404, body: { message: `No fixture answer for ${pathname}` } };
  }
}

/** Serves the answers and the live socket; returns the server so that its caller can close it. */
export function start(port: number = DEFAULT_PORT, host: string = LOCALHOST): Server {
  const server = createServer((request, response) => {
    answer(request.url ?? '/').then(
      ({ status, body }) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(body));
      },
      () => {
        response.writeHead(500, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ message: 'The fixture API failed' }));
      },
    );
  });
  attachSocket(server);
  server.listen(port, host);
  return server;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start(Number(process.argv[2] ?? DEFAULT_PORT), process.argv[3]);
}
