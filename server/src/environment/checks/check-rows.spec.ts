import type { CheckCommandEntity, RunEntity } from '../../history/entities';
import { commitFiles, makeRepo, runGit, writeFiles } from '../../git/repo.spec-helpers';
import type { CheckEntry } from '../image/manifest-types';
import type { EnvironmentInput, FailedCommand, PreparedEnvironment } from '../project/types';
import { addCheckRows } from './check-rows';

const E2E: CheckEntry = { run: 'npx e2e run', name: 'e2e', paths: ['web/'], browser: true };
const API: CheckEntry = { run: 'npm test api', paths: ['api/'] };

function setup(
  files: Record<string, string>,
  moved?: Record<string, string>,
  config: { checks?: CheckEntry[]; docs?: string[] } = {},
  named: FailedCommand[] = [],
) {
  const repo = makeRepo({ 'README.md': 'x\n', 'web/index.html': '<p>a</p>\n', 'api/main.ts': 'a\n' });
  const ref = runGit(repo, ['rev-parse', 'HEAD']).trim();
  let baseTips: Record<string, string> | undefined;
  if (moved) {
    commitFiles(repo, moved);
    baseTips = { web: runGit(repo, ['rev-parse', 'HEAD']).trim() };
  }
  writeFiles(repo, files);
  const added: Partial<CheckCommandEntity>[] = [];
  const deps = {
    documents: { putDocument: jest.fn(async () => undefined), latestBody: jest.fn(async () => null) },
    commands: {
      add: jest.fn(async (row: Partial<CheckCommandEntity>) => {
        added.push(row);
        return row as CheckCommandEntity;
      }),
    },
    live: { log: jest.fn() },
  };
  const prepared = {
    record: { repo: 'web', ref, config: { checks: [E2E, API], ...config } },
  } as unknown as PreparedEnvironment;
  const input = {
    run: { id: 1, activeAttempt: 'a1', baseTips } as RunEntity,
    key: 'r1',
    step: 'checks',
  } as EnvironmentInput;
  const rows = (stateLooks?: boolean) =>
    addCheckRows(deps, {
      input: { ...input, stateLooks },
      mount: { hostPath: repo, containerPath: '/work' },
      prepared,
      named,
      skipped: false,
      offset: 0,
      start: null,
    });
  return { rows, added, deps };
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

describe('a command the last return named', () => {
  it('runs, though the change does not touch its paths', async () => {
    const named = [{ repo: 'web', command: 'npx e2e run', tail: 'failed' }];
    const { rows } = setup({ 'api/main.ts': 'b\n' }, undefined, {}, named);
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
