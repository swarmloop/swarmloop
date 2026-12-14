import { mkdirSync } from 'fs';
import { join } from 'path';
import { repositoryDatabase } from '../repository.spec-helpers';
import { LegacyFiles } from './legacy-files';
import { legacyFile, seedFinishedRun, seedPlannerKey } from './upgrade.spec-helpers';

describe('LegacyFiles', () => {
  let db: Awaited<ReturnType<typeof repositoryDatabase>>;

  beforeEach(async () => {
    db = await repositoryDatabase();
    await seedFinishedRun(db, 'run-1', 1);
  });

  afterEach(() => db.close());

  const listed = async () => {
    const files = await db.app.get(LegacyFiles).list();
    return new Map(files.map((file) => [file.path.slice(join(db.root, 'data').length + 1), file]));
  };

  it('gives each kind of file its run, step and attempt', async () => {
    legacyFile(db, 'run-1-plan-session.json', '{}');
    legacyFile(db, 'run-1-plan-launches.txt', '1\n');
    legacyFile(db, 'run-1-implement-att-1-output.txt', 'stream\n');
    legacyFile(db, 'run-1-setup-output.txt', 'setup\n');
    legacyFile(db, 'run-1-checks-att-1-command-0-log.txt', 'check\n');
    const files = await listed();
    expect(files.get('run-1-plan-session.json')).toMatchObject({ kind: 'session', key: 'run-1', step: 'plan' });
    expect(files.get('run-1-plan-launches.txt')).toMatchObject({ kind: 'launches', step: 'plan' });
    expect(files.get('run-1-implement-att-1-output.txt')).toMatchObject({
      kind: 'output',
      step: 'implement',
      attemptId: 'att-1',
    });
    expect(files.get('run-1-setup-output.txt')).toMatchObject({ kind: 'shell-output', step: 'setup' });
    expect(files.get('run-1-checks-att-1-command-0-log.txt')).toMatchObject({
      kind: 'check-log',
      step: 'checks-att-1-command-0',
    });
    expect(files.get('run-1-plan-session.json')?.run?.key).toBe('run-1');
    expect(files.get('run-1-plan-session.json')?.orphan).toBe(false);
  });

  it('marks a reviewer file that holds only the starting line as a placeholder', async () => {
    legacyFile(db, 'run-1-code-review-code-att-1-output.txt', 'starting\n');
    legacyFile(db, 'run-1-code-review-behavior-att-1-output.txt', 'starting\nprocess started\n{"type":"x"}\n');
    const files = await listed();
    expect(files.get('run-1-code-review-code-att-1-output.txt')?.kind).toBe('placeholder');
    expect(files.get('run-1-code-review-behavior-att-1-output.txt')?.kind).toBe('output');
  });

  it('lists a planner chat, its sessions and a planner turn transcript, and marks a run with no row an orphan', async () => {
    const planner = await seedPlannerKey(db);
    legacyFile(db, `${planner}-chat-session.json`, '{}');
    legacyFile(db, 'turn-a-backlog-plan-output.txt', 'transcript\n');
    legacyFile(db, 'gone-2-plan-session.json', '{}');
    legacyFile(db, 'gone-2-implement-att-1-output.txt', 'out\n');
    const files = await listed();
    expect(files.get(`${planner}-chat-session.json`)).toMatchObject({ kind: 'session', run: null, orphan: false });
    expect(files.get('turn-a-backlog-plan-output.txt')).toMatchObject({ kind: 'planner-transcript', orphan: false });
    expect(files.get('gone-2-plan-session.json')).toMatchObject({ key: 'gone-2', run: null, orphan: true });
    expect(files.get('gone-2-implement-att-1-output.txt')?.orphan).toBe(true);
  });

  it('lists the legacy log and agent-state folders of runs, planners and orphans', async () => {
    const planner = await seedPlannerKey(db);
    for (const folder of ['run-logs', 'agent-state']) {
      for (const key of ['run-1', 'gone-2', planner]) {
        mkdirSync(join(db.root, 'data', folder, key), { recursive: true });
      }
    }
    const files = await listed();
    expect(files.get(join('run-logs', 'run-1'))).toMatchObject({ kind: 'logs-folder', orphan: false });
    expect(files.get(join('agent-state', 'run-1'))?.run?.key).toBe('run-1');
    expect(files.get(join('agent-state', 'gone-2'))).toMatchObject({ kind: 'state-folder', orphan: true });
    expect(files.get(join('agent-state', planner))).toMatchObject({ kind: 'state-folder', orphan: false });
  });

  it('keeps a step that does not resolve visible for a run with a row and skips it for no row', async () => {
    legacyFile(db, 'run-1-nothing-output.txt');
    legacyFile(db, 'gone-2-nothing-output.txt');
    const files = await listed();
    expect(files.get('run-1-nothing-output.txt')?.kind).toBe('unresolved');
    expect(files.has('gone-2-nothing-output.txt')).toBe(false);
  });

  it('leaves the database, the new run folders, uploads, backups and other names alone', async () => {
    legacyFile(db, 'runs/run-1/logs/setup-output-log.txt');
    legacyFile(db, 'uploads/run-1-plan-session.json');
    legacyFile(db, 'swarmloop.sqlite-wal');
    legacyFile(db, 'swarmloop-empty-env');
    legacyFile(db, 'backups/run-1-plan-session.json');
    legacyFile(db, 'notes.txt');
    const files = await listed();
    expect([...files.keys()]).toEqual([]);
  });

  it('gives a file to the run whose key matches it best, not to a run whose key it only starts with', async () => {
    await seedFinishedRun(db, 'run-1-a', 1);
    legacyFile(db, 'run-1-a-implement-att-1-output.txt');
    legacyFile(db, 'run-1-implement-att-1-output.txt');
    const files = await listed();
    expect(files.get('run-1-a-implement-att-1-output.txt')?.key).toBe('run-1-a');
    expect(files.get('run-1-implement-att-1-output.txt')?.key).toBe('run-1');
  });
});
