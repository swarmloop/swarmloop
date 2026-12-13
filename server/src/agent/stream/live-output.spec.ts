import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { stepOutput } from '../../core/output/attempt-output';
import type { LiveLogPart } from '../../contract/views/live';
import type { LiveHub } from '../../live/live.hub';
import { AttemptLog, liveLogFinished, logStillOpen } from './live-output';

const liveLogBody = (root: string, key: string, step: string): Promise<string> => stepOutput(root, key, step, null);
const liveLogCurrent = async (root: string, key: string, step: string): Promise<boolean> =>
  logStillOpen(await liveLogBody(root, key, step));

describe('live log files', () => {
  it('reads a per-repo implement file and skips implement-improve', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-log-'));
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'run-1-implement-swarmloop-output.txt'), 'implement\n');
    writeFileSync(join(root, 'data', 'run-1-implement-improve-swarmloop-output.txt'), 'review\n');
    expect(await liveLogBody(root, 'run-1', 'implement')).toBe('implement\n');
    expect(await liveLogBody(root, 'run-1', 'implement-improve')).toBe('review\n');
  });

  it('keeps each code reviewer on its own file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-review-log-'));
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'run-1-code-review-quality-output.txt'), 'quality\n');
    writeFileSync(join(root, 'data', 'run-1-code-review-security-output.txt'), 'security\n');
    expect(await liveLogBody(root, 'run-1', 'code-review')).toBe('');
    expect(await liveLogBody(root, 'run-1', 'code-review-quality')).toBe('quality\n');
    expect(await liveLogBody(root, 'run-1', 'code-review-security')).toBe('security\n');
  });

  it('treats a result or exit line as finished', () => {
    expect(liveLogFinished('{"type":"thinking"}\n')).toBe(false);
    expect(liveLogFinished('{"type":"result"}\n')).toBe(true);
    expect(liveLogFinished('process exited 0\n')).toBe(true);
    expect(liveLogFinished('process killed: idle\n')).toBe(true);
    expect(liveLogFinished('thinking\nprocess killed: time\nthinking\n')).toBe(false);
    expect(liveLogFinished('process killed: time\nprocess started\n')).toBe(false);
    expect(liveLogFinished('{"type":"tool_call","snippet":"process exited 0"}\n')).toBe(false);
  });

  it('keeps every open reviewer current while they run together', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-current-log-'));
    const directory = join(root, 'data');
    mkdirSync(directory);
    const older = join(directory, 'run-1-code-review-security-output.txt');
    const newer = join(directory, 'run-1-code-review-performance-output.txt');
    const chat = join(directory, 'run-1-chat-output.txt');
    writeFileSync(older, 'thinking\nprocess killed: time\nthinking\n');
    writeFileSync(newer, 'process started\n');
    writeFileSync(chat, 'asking\n');
    expect(await liveLogCurrent(root, 'run-1', 'code-review-security')).toBe(true);
    expect(await liveLogCurrent(root, 'run-1', 'code-review-performance')).toBe(true);
    expect(await liveLogBody(root, 'run-1', 'code-review-security')).toBe('thinking\nprocess killed: time\nthinking\n');
    writeFileSync(newer, 'notes\ndecision: ok\nprocess exited 0\n');
    expect(await liveLogCurrent(root, 'run-1', 'code-review-performance')).toBe(false);
    expect(await liveLogCurrent(root, 'run-1', 'code-review-security')).toBe(true);
    writeFileSync(older, 'starting\n');
    expect(await liveLogCurrent(root, 'run-1', 'code-review-security')).toBe(false);
    writeFileSync(older, 'starting\nprocess started\n');
    expect(await liveLogCurrent(root, 'run-1', 'code-review-security')).toBe(true);
  });

  it('finishes an attempt with one ending line and appends it to the file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-attempt-log-'));
    const directory = join(root, 'data');
    mkdirSync(directory);
    const file = join(directory, 'run-1-code-review-quality-output.txt');
    const log = new AttemptLog(file, 'run-1', 'code-review-quality', 'process started\n', () => ({
      tokensIn: 0,
      tokensOut: 0,
      usd: 0,
    }));
    await log.begin();
    log.note('thinking\n');
    await log.close();
    expect(log.finish('process exited 0')).toBe('thinking\nprocess exited 0\n');
    await log.close();
    expect(readFileSync(file, 'utf8')).toBe('process started\nthinking\nprocess exited 0\n');
    expect(readdirSync(directory).some((name) => name.includes('.tmp'))).toBe(false);
  });

  describe('a long attempt', () => {
    afterEach(() => jest.useRealTimers());

    it('sends only what was appended, appends to the one file, and sends each sample once', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-long-log-'));
      const directory = join(root, 'data');
      const file = join(directory, 'run-1-implement-output.txt');
      const parts: LiveLogPart[] = [];
      const live = {
        changed: () => undefined,
        log: (entry: LiveLogPart) => void parts.push(entry),
      } as unknown as LiveHub;
      const usage = { tokensIn: 0, tokensOut: 0, usd: 0 };
      const log = new AttemptLog(file, 'run-1', 'implement', 'process started\n', () => usage, live);
      await log.begin();
      const inode = statSync(file).ino;
      const chunk = `${'x'.repeat(7999)}\n`;
      for (let index = 0; index < 400; index++) {
        log.note(chunk);
        if (index % 150 === 0) {
          log.addSample({
            sampledAt: `2026-01-01T00:00:0${index / 150}Z`,
            cpuPercent: 1,
            rssBytes: 2,
            source: 'agent',
          });
        }
        jest.advanceTimersByTime(80);
      }
      log.finish('process exited 0');
      await log.close();

      const written = readFileSync(file, 'utf8');
      expect(parts.slice(1).every((part) => part.text.length <= chunk.length + 'process exited 0\n'.length)).toBe(true);
      expect(parts.reduce((next, part) => (part.at === next ? next + part.text.length : -1), 0)).toBe(written.length);
      expect(parts.map((part) => part.text).join('')).toBe(written);
      expect(written.length).toBeGreaterThan(3_000_000);
      expect(statSync(file).ino).toBe(inode);
      expect(readdirSync(directory)).toEqual(['run-1-implement-output.txt']);
      expect(parts.flatMap((part) => part.samples ?? []).map((sample) => sample.at)).toEqual([
        '2026-01-01T00:00:00Z',
        '2026-01-01T00:00:01Z',
        '2026-01-01T00:00:02Z',
      ]);
    });

    it('starts the live view at 0 with the baseline', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-begin-log-'));
      const file = join(root, 'data', 'run-1-implement-output.txt');
      const parts: LiveLogPart[] = [];
      const live = {
        changed: () => undefined,
        log: (entry: LiveLogPart) => void parts.push(entry),
      } as unknown as LiveHub;
      const log = new AttemptLog(
        file,
        'run-1',
        'implement',
        'process started\n',
        () => ({ tokensIn: 0, tokensOut: 0, usd: 0 }),
        live,
      );
      await log.begin();
      await log.close();
      expect(parts).toEqual([expect.objectContaining({ at: 0, text: 'process started\n', samples: [] })]);
    });
  });
});
