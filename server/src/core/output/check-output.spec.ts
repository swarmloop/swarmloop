import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { checkOutputPath, readCheckOutput } from './check-output';
import { runFileOwner } from '../files/run-files';

describe('check output files', () => {
  it('names the file from the run, step, attempt and command and keeps it in the logs folder of the run', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-check-output-'));
    expect(checkOutputPath(root, 'PROJ-1', 'checks', 'att-1', 3)).toBe(
      join(root, 'data', 'runs', 'PROJ-1', 'logs', 'checks-att-1-command-3-log.txt'),
    );
    expect(runFileOwner('PROJ-1-checks-att-1-command-3-log.txt', new Set(['PROJ-1']))).toEqual({
      key: 'PROJ-1',
      kind: 'check-output',
    });
  });

  it('refuses a part that could leave data/', () => {
    for (const attempt of ['../x', 'a/b', 'a\\b']) {
      expect(() => checkOutputPath('/srv', 'PROJ-1', 'checks', attempt, 0)).toThrow('invalid');
    }
    expect(() => checkOutputPath('/srv', 'PROJ-1', 'checks', 'a', -1)).toThrow('invalid');
  });

  it('reads the file written at the check output path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-check-output-'));
    writeFileSync(checkOutputPath(root, 'PROJ-1', 'checks', 'att-1', 3), 'new\n');
    expect(await readCheckOutput(root, 'PROJ-1', 'checks', 'att-1', 3)).toBe('new\n');
  });

  it('returns null when no file exists', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmloop-check-output-'));
    expect(await readCheckOutput(root, 'PROJ-1', 'checks', 'att-1', 3)).toBeNull();
  });
});
