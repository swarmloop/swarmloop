import fsPromises from 'fs/promises';
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  attemptOutputPath,
  knownAttempts,
  hasFinalResult,
  outputFileFor,
  OutputFiles,
  stepOutput,
} from './attempt-output';
import { runFileOwner } from '../files/run-files';
import { FIXTURE_KEYS, outputNameFixture, referenceIsOutputFileOf } from './attempt-output.spec-helpers';

function rootWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-attempt-output-'));
  mkdirSync(join(root, 'data'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(root, 'data', name), body);
  return root;
}

/** True when the one matcher takes the name as an output file of this run. */
function isOutputOf(name: string, key: string): boolean {
  return runFileOwner(name, new Set([key]))?.kind === 'output';
}

describe('attempt output', () => {
  it('knows the output files of a run, for every output step', () => {
    expect(isOutputOf('K-1-plan-output.txt', 'K-1')).toBe(true);
    expect(isOutputOf('K-1-chat-abc-output.txt', 'K-1')).toBe(true);
    expect(isOutputOf('K-1-code-review-report-output.txt', 'K-1')).toBe(true);
    expect(isOutputOf('K-1-plan-output.txt', 'K-2')).toBe(false);
    expect(isOutputOf('swarmloop.sqlite', 'K-1')).toBe(false);
  });

  it("names the file of an attempt, and keeps today's name for a launch without one", () => {
    expect(outputFileFor('/r', 'K-1', 'implement', 'abc')).toBe(attemptOutputPath('/r', 'K-1', 'implement', 'abc'));
    expect(outputFileFor('/r', 'K-1', 'implement', 'abc')).toBe(join('/r', 'data', 'K-1-implement-abc-output.txt'));
    expect(outputFileFor('/r', 'K-1', 'implement', null)).toBe(join('/r', 'data', 'K-1-implement-output.txt'));
  });

  it('reads the file of the attempt first', async () => {
    const root = rootWith({ 'K-1-implement-abc-output.txt': 'new\n', 'K-1-implement-output.txt': 'old\n' });
    expect(await stepOutput(root, 'K-1', 'implement', 'abc')).toBe('new\n');
  });

  it('falls back to the name of older runs', async () => {
    const root = rootWith({ 'K-1-implement-output.txt': 'old\n' });
    expect(await stepOutput(root, 'K-1', 'implement', 'abc')).toBe('old\n');
    expect(await stepOutput(root, 'K-1', 'plan', 'abc')).toBe('');
  });

  it('keeps the live log of the step and does not mix it with implement-improve', async () => {
    const root = rootWith({
      'K-1-implement-abc-output.txt': 'one\n',
      'K-1-implement-improve-def-output.txt': 'two\n',
    });
    expect(await stepOutput(root, 'K-1', 'implement', null)).toBe('one\n');
    expect(await stepOutput(root, 'K-1', 'implement-improve', null)).toBe('two\n');
  });

  describe('OutputFiles', () => {
    it('reads the same outputs as the one-file helpers', async () => {
      const root = rootWith({
        'K-1-implement-abc-output.txt': 'own\n',
        'K-1-plan-def-output.txt': 'newest\n',
        'K-1-research-output.txt': 'old\n',
      });
      const outputs = new OutputFiles(root);
      for (const [step, attempt, file] of [
        ['implement', 'abc', 'K-1-implement-abc-output.txt'],
        ['plan', null, 'K-1-plan-def-output.txt'],
        ['research', 'xyz', 'K-1-research-output.txt'],
        ['commit', null, null],
      ] as const) {
        expect(await outputs.path('K-1', step, attempt)).toBe(file && join(root, 'data', file));
        expect(await outputs.read('K-1', step, attempt)).toBe(await stepOutput(root, 'K-1', step, attempt));
      }
      expect(await outputs.read('K-1', 'plan', null)).toBe('newest\n');
      expect(await outputs.attemptIds('K-1', 'plan')).toEqual(['def']);
    });

    it('lists the data folder once for all lookups of one flow', async () => {
      const root = rootWith({ 'K-1-plan-def-output.txt': 'a\n' });
      const outputs = new OutputFiles(root);
      expect(await outputs.path('K-1', 'plan', null)).toBe(join(root, 'data', 'K-1-plan-def-output.txt'));
      writeFileSync(join(root, 'data', 'K-1-commit-ghi-output.txt'), 'b\n');
      expect(await outputs.path('K-1', 'commit', null)).toBeNull();
      expect(await new OutputFiles(root).path('K-1', 'commit', null)).toBe(
        join(root, 'data', 'K-1-commit-ghi-output.txt'),
      );
    });
  });

  describe('stepOutput', () => {
    /** Ids sort opposite to age: 'zzz' is the older attempt, 'aaa' the newer one. */
    function twoAttempts(): string {
      const root = rootWith({ 'K-1-implement-zzz-output.txt': 'first\n', 'K-1-implement-aaa-output.txt': 'second\n' });
      utimesSync(join(root, 'data', 'K-1-implement-zzz-output.txt'), new Date(1000), new Date(1000));
      utimesSync(join(root, 'data', 'K-1-implement-aaa-output.txt'), new Date(2000), new Date(2000));
      return root;
    }

    it('reads the file of the attempt it is given', async () => {
      const root = twoAttempts();
      expect(await stepOutput(root, 'K-1', 'implement', 'zzz')).toBe('first\n');
      expect(await stepOutput(root, 'K-1', 'implement', 'aaa')).toBe('second\n');
    });

    it('reads the newest attempt without an id, whatever the ids sort like', async () => {
      expect(await stepOutput(twoAttempts(), 'K-1', 'implement', null)).toBe('second\n');
    });

    it('does not take the file of another attempt for an id with no file', async () => {
      expect(await stepOutput(twoAttempts(), 'K-1', 'implement', 'missing')).toBe('');
    });

    it('does not take a sibling step, a launch record or a temp file for an attempt file', async () => {
      const root = rootWith({
        'K-1-code-review-quality-abc-output.txt': 'quality\n',
        'K-1-code-review-launches.txt': '1\n',
        'K-1-code-review-abc-output.txt.1.tmp': 'half\n',
      });
      expect(await stepOutput(root, 'K-1', 'code-review', null)).toBe('');
      expect(await stepOutput(root, 'K-1', 'code-review-quality', null)).toBe('quality\n');
    });

    it('reads the single old-name file of a run from before attempts', async () => {
      const root = rootWith({ 'K-1-implement-output.txt': 'old\n' });
      expect(await stepOutput(root, 'K-1', 'implement', null)).toBe('old\n');
    });

    it('ignores the old-name file once the step has attempt files', async () => {
      const root = rootWith({ 'K-1-implement-output.txt': 'old\n', 'K-1-implement-abc-output.txt': 'new\n' });
      expect(await stepOutput(root, 'K-1', 'implement', null)).toBe('new\n');
    });
  });

  it('gives the same answer as before for 2 000 names', () => {
    const names = outputNameFixture();
    expect(names.length).toBeGreaterThanOrEqual(2000);
    for (const key of FIXTURE_KEYS) {
      for (const name of names) {
        expect([name, isOutputOf(name, key)]).toEqual([name, referenceIsOutputFileOf(name, key)]);
      }
    }
  });

  describe('with the attempt ids the database holds', () => {
    afterEach(() => jest.restoreAllMocks());

    it('lists no folder and returns the newest known attempt file', async () => {
      const root = rootWith({ 'K-1-chat-old-output.txt': 'old\n', 'K-1-chat-new-output.txt': 'new\n' });
      utimesSync(join(root, 'data', 'K-1-chat-old-output.txt'), 1000, 1000);
      utimesSync(join(root, 'data', 'K-1-chat-new-output.txt'), 2000, 2000);
      const listing = jest.spyOn(fsPromises, 'readdir');
      const known = knownAttempts('active', [
        { attemptId: 'old' },
        { attemptId: null },
        { attemptId: 'new' },
        { attemptId: 'old' },
      ]);
      expect(known).toEqual(['old', 'new', 'active']);
      const files = new OutputFiles(root, { attempts: known });
      expect(await files.path('K-1', 'chat', null)).toBe(join(root, 'data', 'K-1-chat-new-output.txt'));
      expect(await files.attemptIds('K-1', 'chat')).toEqual(['new', 'old']);
      expect(listing).not.toHaveBeenCalled();
    });

    it('lists data/ once for a run with no attempt rows', async () => {
      const root = rootWith({ 'K-1-chat-abc-output.txt': 'a\n' });
      const listing = jest.spyOn(fsPromises, 'readdir');
      const files = new OutputFiles(root, { attempts: [] });
      expect(await files.path('K-1', 'chat', null)).toBe(join(root, 'data', 'K-1-chat-abc-output.txt'));
      expect(await files.attemptIds('K-1', 'chat')).toEqual(['abc']);
      expect(listing).toHaveBeenCalledTimes(1);
    });

    it('finds an attempt file no known id names from names listed beforehand', async () => {
      const root = rootWith({ 'K-1-chat-lost-output.txt': 'lost\n' });
      const files = new OutputFiles(root, { names: ['K-1-chat-lost-output.txt'] });
      expect(await files.read('K-1', 'chat', null)).toBe('lost\n');
    });
  });

  it("finds the output a shell step wrote in the run's logs folder by its step name, and creates nothing when it is absent", async () => {
    const root = rootWith({});
    expect(await new OutputFiles(root).path('K-1', 'setup', null)).toBeNull();
    expect(existsSync(join(root, 'data', 'runs'))).toBe(false);
    const file = join(root, 'data', 'runs', 'K-1', 'logs', 'setup-output-log.txt');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, 'installed\n');
    expect(await new OutputFiles(root).read('K-1', 'setup', null)).toBe('installed\n');
  });

  it('sees a final result line', () => {
    expect(hasFinalResult('x\n{"type":"result","subtype":"success"}\n')).toBe(true);
    expect(hasFinalResult('process started\n')).toBe(false);
  });
});
