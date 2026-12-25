import { existsSync, mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  keptTail,
  markedTail,
  RUN_LOGS_PATH,
  runLogContainerPath,
  runLogDir,
  runLogMount,
  runLogPath,
} from './run-logs';

const root = () => mkdtempSync(join(tmpdir(), 'swarmloop-run-logs-'));

describe('run logs', () => {
  it('names a file inside the run folder and creates the folder', () => {
    const base = root();
    const file = runLogPath(base, 'PROJ-1', 'checks-a-command-0');
    expect(file).toBe(join(base, 'data', 'runs', 'PROJ-1', 'logs', 'checks-a-command-0-log.txt'));
    expect(existsSync(join(base, 'data', 'runs', 'PROJ-1', 'logs'))).toBe(true);
  });

  it('refuses a key or name that could leave the folder', () => {
    const base = root();
    for (const bad of ['../x', 'a/b', 'a\\b']) {
      expect(() => runLogDir(base, bad)).toThrow('invalid');
      expect(() => runLogPath(base, bad, 'x')).toThrow('invalid');
      expect(() => runLogPath(base, 'PROJ-1', bad)).toThrow('invalid');
    }
    expect(() => runLogDir(base, '')).toThrow('invalid');
  });

  it('names the path of a log inside the sandbox', () => {
    expect(RUN_LOGS_PATH).toBe('/work/logs');
    expect(runLogContainerPath('/any/dir/x-log.txt')).toBe('/work/logs/x-log.txt');
  });

  it('mounts the run folder read-only', () => {
    const base = root();
    expect(runLogMount(base, 'PROJ-1')).toEqual({
      hostPath: join(base, 'data', 'runs', 'PROJ-1', 'logs'),
      containerPath: '/work/logs',
      readonly: true,
    });
    expect(existsSync(join(base, 'data', 'runs', 'PROJ-1', 'logs'))).toBe(true);
  });

  describe('markedTail', () => {
    const lines = Array.from({ length: 500 }, (_, i) => `line ${i}`);

    it('puts the mark before the kept end when lines were left out', () => {
      expect(markedTail(lines, 500, 80, 6000, '/d/run-logs/r/x-log.txt')).toBe(
        `… 420 earlier lines not shown; the whole output: /work/logs/x-log.txt\n${lines.slice(-80).join('\n')}`,
      );
    });

    it('counts a line cut by the character limit as shown', () => {
      const tail = markedTail(lines, 500, 80, 100, '/d/x-log.txt');
      const kept = lines.slice(-80).join('\n').slice(-100);
      const shown = kept.split('\n').length;
      expect(tail).toBe(`… ${500 - shown} earlier lines not shown; the whole output: /work/logs/x-log.txt\n${kept}`);
    });

    it('adds no mark when nothing was cut', () => {
      expect(markedTail(lines.slice(0, 10), 10, 80, 6000, '/d/x-log.txt')).toBe(lines.slice(0, 10).join('\n'));
    });
  });

  describe('keptTail', () => {
    it('returns an output that fits as it is and writes no file', async () => {
      const file = runLogPath(root(), 'PROJ-1', 'fits');
      expect(await keptTail('one\ntwo', file)).toBe('one\ntwo');
      expect(existsSync(file)).toBe(false);
    });

    it('marks the lines left out and writes the whole output to the file', async () => {
      const file = runLogPath(root(), 'PROJ-1', 'long');
      const whole = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n');
      const tail = await keptTail(whole, file);
      expect(tail.split('\n')[0]).toBe(`… 40 earlier lines not shown; the whole output: ${runLogContainerPath(file)}`);
      expect(tail.endsWith('line 99')).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe(whole);
    });

    it('says so when only part of a line is left out', async () => {
      const file = runLogPath(root(), 'PROJ-1', 'wide');
      const tail = await keptTail('x'.repeat(3000), file);
      expect(tail).toBe(
        `… part of a line not shown; the whole output: ${runLogContainerPath(file)}\n${'x'.repeat(2000)}`,
      );
      expect(readFileSync(file, 'utf8')).toHaveLength(3000);
    });
  });
});
