import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RunCheckFileView, RunReportView } from '@contract/documents/run-files';
import { runFilesView } from '../../../../../test/fixtures/fixtures';
import { CheckFiles } from './check-files';

const file = (overrides: Partial<RunCheckFileView>): RunCheckFileView => ({
  attempt: 1,
  repo: 'web',
  index: 0,
  command: 'npm run e2e',
  kind: 'image',
  name: 'home.png',
  path: '/files/run-1/images/check-files/1/web/0/home.png',
  ...overrides,
});

const report: RunReportView = {
  attempt: 1,
  repo: 'web',
  index: 0,
  command: 'npm run e2e',
  path: '/files/run-1/images/check-files/1/web/0/index.html',
  archive: '/runs/run-1/check-files/1/web/0/archive',
};

function shown(checkFiles: RunCheckFileView[], reports: RunReportView[] = []) {
  return render(
    <CheckFiles
      files={runFilesView({ checkFiles, reports })}
      runKey="run-1"
      attempt={1}
      repo="web"
      command="npm run e2e"
    />,
  );
}

describe('CheckFiles', () => {
  it('shows a screenshot as a thumbnail, a video in a player and a trace as a download, each in words', () => {
    const { container } = shown([
      file({}),
      file({ kind: 'video', name: 'run.webm', path: '/files/run-1/images/check-files/1/web/0/run.webm' }),
      file({ kind: 'trace', name: 'trace.zip', path: '/files/run-1/images/check-files/1/web/0/trace.zip' }),
    ]);

    expect(screen.getByRole('button', { name: 'Screenshot: home.png' })).toBeInTheDocument();
    expect(container.querySelector('video[controls]')).toHaveAttribute(
      'src',
      '/swarmloop-api/files/run-1/images/check-files/1/web/0/run.webm',
    );
    expect(screen.getByText('Video: run.webm')).toBeInTheDocument();
    const trace = screen.getByRole('link', { name: 'Trace: trace.zip' });
    expect(trace).toHaveAttribute('download', 'trace.zip');
    expect(trace).toHaveAttribute('href', '/swarmloop-api/files/run-1/images/check-files/1/web/0/trace.zip');
  });

  it('names a kept report with Open report and Download archive, and still shows its screenshots', () => {
    shown(
      [
        file({ kind: 'page', name: 'index.html', path: report.path }),
        file({ kind: 'data', name: 'data.json' }),
        file({}),
      ],
      [report],
    );

    expect(screen.getByText('Report')).toBeInTheDocument();
    expect(screen.getByText('index.html and 2 more files')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open report →' })).toHaveAttribute('href', '/runs/run-1/reports/1/web/0');
    const archive = screen.getByRole('link', { name: 'Download archive' });
    expect(archive).toHaveAttribute('href', '/swarmloop-api/runs/run-1/check-files/1/web/0/archive');
    expect(archive).toHaveAttribute('download');
    expect(screen.getByRole('button', { name: 'Screenshot: home.png' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Data: data.json' })).not.toBeInTheDocument();
  });

  it('links the page, data and text files of a check without a report', () => {
    shown([
      file({ kind: 'page', name: 'summary.html', path: '/files/run-1/images/check-files/1/web/0/summary.html' }),
      file({ kind: 'data', name: 'data.json', path: '/files/run-1/images/check-files/1/web/0/data.json' }),
      file({ kind: 'text', name: 'notes.txt', path: '/files/run-1/images/check-files/1/web/0/notes.txt' }),
    ]);

    expect(screen.queryByText('Report')).not.toBeInTheDocument();
    for (const [name, path] of [
      ['Page: summary.html', 'summary.html'],
      ['Data: data.json', 'data.json'],
      ['Text: notes.txt', 'notes.txt'],
    ]) {
      const link = screen.getByRole('link', { name });
      expect(link).toHaveAttribute('href', `/swarmloop-api/files/run-1/images/check-files/1/web/0/${path}`);
      expect(link).toHaveAttribute('rel', 'noreferrer');
    }
  });

  it('leaves out the files of another command, repository or attempt', () => {
    const { container } = shown([
      file({ name: 'mine.png' }),
      file({ name: 'other-command.png', command: 'npm run lint' }),
      file({ name: 'other-repo.png', repo: 'api' }),
      file({ name: 'other-attempt.png', attempt: 2 }),
    ]);

    expect(screen.getByRole('button', { name: 'Screenshot: mine.png' })).toBeInTheDocument();
    expect(container.querySelectorAll('img')).toHaveLength(1);
  });

  it('shows nothing when no file matches', () => {
    const { container } = shown([file({ attempt: 2 })]);

    expect(container).toBeEmptyDOMElement();
  });
});
