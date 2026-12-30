import type { CheckCommandEntity, RunEntity } from '../../history/entities';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { commitFiles, makeRepo, runGit, writeFiles } from '../../git/repo.spec-helpers';
import type { CheckEntry } from '../image/manifest-types';
import type { EnvironmentInput, PreparedEnvironment } from '../project/types';
import type { WaitsFor } from './pipeline-named';
import { checkRun } from '../project/config';
import { visitStart, type CommandPass, type VisitStart } from './check-passes';
import { addCheckRows } from './check-rows';

const E2E: CheckEntry = { run: 'npx e2e run', name: 'e2e', paths: ['web/'], browser: true };
const API: CheckEntry = { run: 'npm test api', paths: ['api/'] };
const COMPOSE = 'services:\n  db:\n    image: postgres:16\n';

function setup(
  files: Record<string, string>,
  moved?: Record<string, string>,
  config: { checks?: CheckEntry[]; docs?: string[] } = {},
  waits: WaitsFor = () => false,
) {
  const repo = makeRepo({
    'README.md': 'x\n',
    'web/index.html': '<p>a</p>\n',
    'api/main.ts': 'a\n',
    'compose.yaml': COMPOSE,
  });
  const ref = runGit(repo, ['rev-parse', 'HEAD']).trim();
  let baseTips: Record<string, string> | undefined;
  if (moved) {
    commitFiles(repo, moved);
    baseTips = { web: runGit(repo, ['rev-parse', 'HEAD']).trim() };
  }
  writeFiles(repo, files);
  const added: Partial<CheckCommandEntity>[] = [];
  const deps = {
    documents: {
      putDocument: jest.fn(async () => undefined),
      latestBody: jest.fn(async (): Promise<string | null> => null),
    },
    commands: {
      add: jest.fn(async (row: Partial<CheckCommandEntity>) => {
        added.push(row);
        return row as CheckCommandEntity;
      }),
    },
    live: { log: jest.fn() },
  };
  const prepared = {
    launch: { image: 'node:22' },
    record: { repo: 'web', ref, config: { checks: [E2E, API], ...config } },
  } as unknown as PreparedEnvironment;
  const input = {
    run: { id: 1, activeAttempt: 'a1', baseTips } as RunEntity,
    key: 'r1',
    step: 'checks',
  } as EnvironmentInput;
  const mount: SandboxMount = { hostPath: repo, containerPath: '/work' };
  const rows = (stateLooks?: boolean, start: VisitStart | null = null) =>
    addCheckRows(deps, {
      input: { ...input, stateLooks },
      mount,
      prepared,
      waits,
      skipped: false,
      offset: 0,
      start,
    });
  return { rows, added, deps, repo, mount, prepared };
}

describe('a browser check and its paths', () => {
  it('is skipped, and never reaches the pool, when the change does not touch its paths', async () => {
    const { rows, added, deps } = setup({ 'api/main.ts': 'b\n' });
    const result = await rows();
    expect(result.rows.map((row) => row.command)).toEqual(['npm test api']);
    expect(result.byPaths).toBe(1);
    expect(added[0]).toMatchObject({ command: 'npx e2e run', status: 'skipped' });
    expect(deps.live.log).toHaveBeenCalledWith(expect.objectContaining({ body: 'e2e: no change under web/\n' }));
  });

  it('runs when the change touches its paths, and the others with paths wait', async () => {
    const { rows } = setup({ 'web/index.html': '<p>b</p>\n' });
    expect((await rows()).rows.map((row) => row.command)).toEqual(['npx e2e run']);
  });

  it('runs though the change does not touch its paths, while the run has state looks, so its files are kept in this attempt', async () => {
    const { rows } = setup({ 'api/main.ts': 'b\n' });
    expect((await rows(true)).rows.map((row) => row.command)).toEqual(['npx e2e run', 'npm test api']);
  });
});

describe('a base that moved after the run started', () => {
  const webMoved = { 'web/index.html': '<p>main</p>\n' };

  it('skips the web check for a server-only change, though main gained files under web/', async () => {
    const { rows, deps } = setup({ 'api/main.ts': 'b\n' }, webMoved);
    const result = await rows();
    expect(result.rows.map((row) => row.command)).toEqual(['npm test api']);
    expect(result.byPaths).toBe(1);
    expect(deps.live.log).toHaveBeenCalledWith(expect.objectContaining({ body: 'e2e: no change under web/\n' }));
  });

  it('runs the web check when the run changes a file under web/', async () => {
    const { rows } = setup({ 'web/index.html': '<p>own</p>\n' }, webMoved);
    expect((await rows()).rows.map((row) => row.command)).toEqual(['npx e2e run']);
  });

  it('runs the web check when the run adds an untracked file under web/', async () => {
    const { rows } = setup({ 'web/new.html': '<p>new</p>\n' }, webMoved);
    expect((await rows()).rows.map((row) => row.command)).toEqual(['npx e2e run']);
  });

  it('skips every command with paths when the run changes only a file outside every list', async () => {
    const { rows, deps } = setup({ 'README.md': 'own\n' }, webMoved);
    const result = await rows();
    expect(result.rows).toEqual([]);
    expect(result.byPaths).toBe(2);
    expect(deps.live.log).toHaveBeenCalledWith(expect.objectContaining({ body: 'e2e: no change under web/\n' }));
  });

  it('does not count what main gained outside every list as a change of the run', async () => {
    const { rows } = setup({ 'api/main.ts': 'b\n' }, { 'README.md': 'main\n' });
    const result = await rows();
    expect(result.rows.map((row) => row.command)).toEqual(['npm test api']);
    expect(result.byPaths).toBe(1);
  });
});

describe('a change under docs', () => {
  const docs = ['README.md'];

  it('is not outside every list: the commands with paths it does not touch are skipped', async () => {
    const { rows, deps } = setup({ 'README.md': 'own\n' }, undefined, { docs });
    const result = await rows();
    expect(result.rows).toEqual([]);
    expect(result.byPaths).toBe(2);
    expect(deps.live.log).toHaveBeenCalledWith(expect.objectContaining({ body: 'e2e: no change under web/\n' }));
  });

  it('still runs a command whose own paths name the file, and skips the others', async () => {
    const readme: CheckEntry = { run: 'npm run readme', name: 'readme', paths: ['README.md'] };
    const { rows } = setup({ 'README.md': 'own\n' }, undefined, { checks: [E2E, API, readme], docs });
    expect((await rows()).rows.map((row) => row.command)).toEqual(['npm run readme']);
  });

  it('skips the commands with paths for a file outside the docs as well', async () => {
    const { rows } = setup({ 'notes.txt': 'own\n' }, undefined, { docs });
    expect((await rows()).rows).toEqual([]);
  });
});

describe('a waiting command, named by a failed pipeline and not passed since', () => {
  it('runs, though the change does not touch its paths', async () => {
    const waits: WaitsFor = (repo, command) => repo === 'web' && command === 'npx e2e run';
    const { rows } = setup({ 'api/main.ts': 'b\n' }, undefined, {}, waits);
    expect((await rows()).rows.map((row) => row.command)).toEqual(['npx e2e run', 'npm test api']);
  });
});

describe('a change under one command and outside every list', () => {
  it('runs only the command whose paths the change touches', async () => {
    const { rows } = setup({ 'README.md': 'own\n', 'web/index.html': '<p>b</p>\n' });
    const result = await rows();
    expect(result.rows.map((row) => row.command)).toEqual(['npx e2e run']);
    expect(result.byPaths).toBe(1);
  });
});

describe('a command that passed earlier in the run, beside services', () => {
  const services = (use: Record<string, { clock?: boolean }> = { db: {} }) => ({
    config: { compose: 'compose.yaml', use },
    commit: 'x',
  });

  async function earlierPass(withServices = true) {
    const flow = setup({ 'api/main.ts': 'b\n' });
    if (withServices) {
      flow.prepared.services = services();
    }
    const startOf = () => visitStart(flow.mount, flow.prepared, async () => 'sha256:aaaa\n');
    const first = (await startOf()) as VisitStart;
    const pass: CommandPass = {
      tree: first.tree,
      generation: undefined,
      imageId: first.imageId,
      check: API,
      setup: undefined,
      hosts: undefined,
      services: first.services,
      at: '2026-12-25T10:00:00.000Z',
    };
    const store = (stored: Partial<CommandPass>) =>
      flow.deps.documents.latestBody.mockResolvedValue(
        JSON.stringify({ commands: { [checkRun(API)]: { ...pass, ...stored } } }),
      );
    store({});
    const visit = async () => (await flow.rows(false, await startOf())).rows.map((row) => row.command);
    return { ...flow, store, visit, first };
  }

  it('skips the command under the same services', async () => {
    const { visit, deps } = await earlierPass();
    expect(await visit()).toEqual([]);
    expect(deps.live.log).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'npm test api: passed on these files at 2026-12-25T10:00:00.000Z\n' }),
    );
  });

  it('runs the command when the compose file changed, though its paths are untouched', async () => {
    const { visit, repo } = await earlierPass();
    writeFiles(repo, { 'compose.yaml': `${COMPOSE}    environment:\n      A: b\n` });
    expect(await visit()).toEqual(['npm test api']);
  });

  it('runs the command when a service now takes the clock', async () => {
    const { visit, prepared } = await earlierPass();
    prepared.services = services({ db: { clock: true } });
    expect(await visit()).toEqual(['npm test api']);
  });

  it('runs the command whose pass was stored without services', async () => {
    const { visit, store } = await earlierPass();
    store({ services: undefined });
    expect(await visit()).toEqual(['npm test api']);
  });

  it('skips the command of a repository that names no services, as before', async () => {
    const { visit, first } = await earlierPass(false);
    expect(first.services).toBeNull();
    expect(await visit()).toEqual([]);
  });

  it('has no start, so nothing is skipped, when the compose file is not in the tree', async () => {
    const { prepared, mount } = setup({ 'api/main.ts': 'b\n' });
    prepared.services = { config: { compose: 'missing.yaml', use: { db: {} } }, commit: 'x' };
    expect(await visitStart(mount, prepared, async () => 'sha256:aaaa\n')).toBeNull();
  });
});

describe('a browser check that passed earlier on the same files', () => {
  /** The commands a visit runs, after a pass of the browser check stored with `stored` on the same files. */
  async function visitAfterPass(stored: Partial<CommandPass>) {
    const flow = setup({ 'web/index.html': '<p>b</p>\n' });
    const start = (await visitStart(flow.mount, flow.prepared, async () => 'sha256:aaaa\n')) as VisitStart;
    const pass: CommandPass = {
      tree: start.tree,
      generation: undefined,
      imageId: start.imageId,
      check: E2E,
      setup: undefined,
      hosts: undefined,
      services: start.services,
      at: '2026-12-25T10:00:00.000Z',
      ...stored,
    };
    flow.deps.documents.latestBody.mockResolvedValue(JSON.stringify({ commands: { [checkRun(E2E)]: pass } }));
    return (await flow.rows(false, start)).rows.map((row) => row.command);
  }

  it('runs again when its pass was stored without screens, though everything else matches', async () => {
    expect(await visitAfterPass({})).toEqual(['npx e2e run']);
  });

  it('is skipped when its pass saw the same screens, which the tree without a manifest has as none', async () => {
    expect(await visitAfterPass({ screens: null })).toEqual([]);
  });
});
