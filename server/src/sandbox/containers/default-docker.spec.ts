import { defaultDocker } from './default-docker';

jest.mock('child_process', () => ({ execFile: jest.fn() }));

describe('defaultDocker', () => {
  it('keeps a whole build log: its output buffer is 64 MB, not the 1 MB default', async () => {
    const { execFile } = jest.requireMock<{ execFile: jest.Mock }>('child_process');
    execFile.mockImplementation(
      (_file: string, _args: string[], _options: unknown, callback: (error: null, stdout: string) => void) => {
        callback(null, 'built');
      },
    );

    await expect(defaultDocker(['buildx', 'build'])).resolves.toBe('built');

    expect(execFile.mock.calls[0]?.[2]).toMatchObject({ maxBuffer: 64 * 1024 * 1024 });
  });
});
