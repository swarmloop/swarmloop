import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunCheckFileView } from '@contract/documents/run-files';
import { getRunFiles } from '../../../../../lib/endpoints/endpoints';
import { runFilesView } from '../../../../../test/fixtures/fixtures';
import { CheckFiles } from './check-files';

vi.mock('../../../../../lib/endpoints/endpoints', () => ({ getRunFiles: vi.fn() }));

const file = (overrides: Partial<RunCheckFileView>): RunCheckFileView => ({
  attempt: 1,
  repo: 'web',
  command: 'npm run e2e',
  kind: 'image',
  name: 'home.png',
  path: '/files/run-1/images/check-files/1/web/0/home.png',
  ...overrides,
});

function shown(checkFiles: RunCheckFileView[]) {
  vi.mocked(getRunFiles).mockResolvedValue(runFilesView({ checkFiles }));
  return render(<CheckFiles runKey="run-1" revision="r1" attempt={1} repo="web" command="npm run e2e" />);
}

beforeEach(() => {
  vi.mocked(getRunFiles).mockReset();
});

describe('CheckFiles', () => {
  it('shows a screenshot as a thumbnail, a video in a player and a trace as a download, each in words', async () => {
    const { container } = shown([
      file({}),
      file({ kind: 'video', name: 'run.webm', path: '/files/run-1/images/check-files/1/web/0/run.webm' }),
      file({ kind: 'trace', name: 'trace.zip', path: '/files/run-1/images/check-files/1/web/0/trace.zip' }),
    ]);

    expect(await screen.findByRole('button', { name: 'Screenshot: home.png' })).toBeInTheDocument();
    expect(container.querySelector('video[controls]')).toHaveAttribute(
      'src',
      '/swarmloop-api/files/run-1/images/check-files/1/web/0/run.webm',
    );
    expect(screen.getByText('Video: run.webm')).toBeInTheDocument();
    const trace = screen.getByRole('link', { name: 'Trace: trace.zip' });
    expect(trace).toHaveAttribute('download', 'trace.zip');
    expect(trace).toHaveAttribute('href', '/swarmloop-api/files/run-1/images/check-files/1/web/0/trace.zip');
  });

  it('leaves out the files of another command, repository or attempt', async () => {
    const { container } = shown([
      file({ name: 'mine.png' }),
      file({ name: 'other-command.png', command: 'npm run lint' }),
      file({ name: 'other-repo.png', repo: 'api' }),
      file({ name: 'other-attempt.png', attempt: 2 }),
    ]);

    expect(await screen.findByRole('button', { name: 'Screenshot: mine.png' })).toBeInTheDocument();
    expect(container.querySelectorAll('img')).toHaveLength(1);
  });

  it('shows nothing when no file matches', async () => {
    const { container } = shown([file({ attempt: 2 })]);

    await vi.waitFor(() => expect(getRunFiles).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
