import type { CheckCommandEntity, RunEntity } from '../../history/entities';
import { makeRepo, runGit, writeFiles } from '../../git/repo.spec-helpers';
import type { CheckEntry } from '../image/manifest-types';
import type { EnvironmentInput, PreparedEnvironment } from '../project/types';
import { addCheckRows } from './check-rows';

const E2E: CheckEntry = { run: 'npx e2e run', name: 'e2e', paths: ['web/'], browser: true };
const API: CheckEntry = { run: 'npm test api', paths: ['api/'] };

function setup(files: Record<string, string>) {
  const repo = makeRepo({ 'README.md': 'x\n', 'web/index.html': '<p>a</p>\n', 'api/main.ts': 'a\n' });
  const ref = runGit(repo, ['rev-parse', 'HEAD']).trim();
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
    record: { repo: 'web', ref, config: { checks: [E2E, API] } },
  } as unknown as PreparedEnvironment;
  const input = { run: { id: 1, activeAttempt: 'a1' } as RunEntity, key: 'r1', step: 'checks' } as EnvironmentInput;
  const rows = () =>
    addCheckRows(deps, {
      input,
      mount: { hostPath: repo, containerPath: '/work' },
      prepared,
      named: [],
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
});
