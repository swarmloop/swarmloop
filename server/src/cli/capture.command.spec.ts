import 'reflect-metadata';
import type { RepositoryCapture } from '../pipeline/repository-capture';
import type { CaptureResult } from '../steps/shared/screens/screen-capture';
import { CaptureCommand } from './capture.command';

const image = { step: 'checks', round: '1', kind: 'screenshot' as const, screen: 'home', width: 20, height: 10 };

async function capture(result: CaptureResult, args = ['/repo']) {
  const asked: [string, string[]][] = [];
  const captures = {
    capturePages: (path: string, names: string[]) => {
      asked.push([path, names]);
      return Promise.resolve(result);
    },
  } as unknown as RepositoryCapture;
  const out = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const err = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    await new CaptureCommand(captures).run(args);
    const text = (spy: jest.SpyInstance) => spy.mock.calls.map(([chunk]) => String(chunk)).join('');
    return { asked, stdout: text(out), stderr: text(err) };
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
}

describe('CaptureCommand', () => {
  afterEach(() => {
    process.exitCode = undefined;
  });

  it('prints the log and the image paths and leaves the exit code alone when the capture is ok', async () => {
    const { asked, stdout, stderr } = await capture(
      { ok: true, images: [{ ...image, path: '/files/capture-cli/images/checks/1/home-20x10.png' }], log: 'rendered' },
      ['/repo', 'home'],
    );
    expect(asked).toEqual([['/repo', ['home']]]);
    expect(stdout).toBe('rendered\n/files/capture-cli/images/checks/1/home-20x10.png\n');
    expect(stderr).toBe('');
    expect(process.exitCode).toBeUndefined();
  });

  it('prints the log to stderr and exits 1 when a capture failed', async () => {
    const { stdout, stderr } = await capture({ ok: false, images: [], log: 'font Inter did not load' });
    expect(stderr).toBe('font Inter did not load\n');
    expect(stdout).toBe('');
    expect(process.exitCode).toBe(1);
  });
});
