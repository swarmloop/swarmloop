import type { ComponentProps, ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunReportView } from '@contract/documents/run-files';
import { getFlow, getSession } from '../../../lib/endpoints/endpoints';
import { LiveBridgeProvider, SidePanelProvider } from '../../shell';
import { RunsListProvider } from '../../runs';
import { resetFakeSocket } from '../../../test/environment/fake-socket';
import { flowView, runFilesView } from '../../../test/fixtures/fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { ReportPage } from './screen';

vi.mock('../../../lib/endpoints/endpoints', () => ({
  getFlow: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const RUNS_LIST = { runs: [] } as unknown as ComponentProps<typeof RunsListProvider>['value'];

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>
        <RunsListProvider value={RUNS_LIST}>
          <SidePanelProvider>{children}</SidePanelProvider>
        </RunsListProvider>
      </LiveBridgeProvider>
    </QueryWrapper>
  );
}

const report = (attempt: number, index: number, command: string): RunReportView => ({
  attempt,
  repo: 'web',
  index,
  command,
  path: `/files/run-1/images/check-files/${attempt}/web/${index}/index.html`,
  archive: `/runs/run-1/check-files/${attempt}/web/${index}/archive`,
});

const reports = [report(2, 1, 'npm run report'), report(1, 0, 'npm run e2e')];

function open(path: string, held: RunReportView[] = reports) {
  window.history.pushState(null, '', path);
  vi.mocked(getFlow).mockResolvedValue(flowView({ files: runFilesView({ reports: held }) }));
  return render(<ReportPage runKey="run-1" />, { wrapper: Wrapper });
}

beforeEach(() => {
  resetFakeSocket();
  vi.mocked(getSession).mockResolvedValue({ user: 'alice' });
});

describe('ReportPage', () => {
  it('opens the newest report for /reports and the named one for its path', async () => {
    const newest = open('/runs/run-1/reports');
    expect(await screen.findByTitle('Report of npm run report')).toHaveAttribute(
      'src',
      '/swarmloop-api/files/run-1/images/check-files/2/web/1/index.html',
    );
    expect(screen.getByText('checks attempt 2 · web', { exact: false })).toBeInTheDocument();
    newest.unmount();

    open('/runs/run-1/reports/1/web/0');
    expect(await screen.findByTitle('Report of npm run e2e')).toHaveAttribute(
      'src',
      '/swarmloop-api/files/run-1/images/check-files/1/web/0/index.html',
    );
  });

  it('offers the archive and the report alone, and the way back to the run', async () => {
    open('/runs/run-1/reports');
    await screen.findByTitle('Report of npm run report');

    const archive = screen.getByRole('link', { name: 'Download archive' });
    expect(archive).toHaveAttribute('href', '/swarmloop-api/runs/run-1/check-files/2/web/1/archive');
    expect(archive).toHaveAttribute('download');
    const alone = screen.getByRole('link', { name: 'Open alone' });
    expect(alone).toHaveAttribute('href', '/swarmloop-api/files/run-1/images/check-files/2/web/1/index.html');
    expect(alone).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('heading', { name: 'Report' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Run one/ })).toHaveAttribute('href', '/runs/run-1');
  });

  it('starts the line with the epic link of a part, and with no link for a run that belongs nowhere', async () => {
    window.history.pushState(null, '', '/runs/run-1/reports');
    vi.mocked(getFlow).mockResolvedValue(flowView({ parentKey: 'epic-1', files: runFilesView({ reports }) }));
    const part = render(<ReportPage runKey="run-1" />, { wrapper: Wrapper });
    const epic = await screen.findByRole('link', { name: 'Epic · epic-1' });
    expect(epic).toHaveAttribute('href', '/runs/epic-1');
    expect(epic.compareDocumentPosition(screen.getByText('run-1')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    part.unmount();

    open('/runs/run-1/reports');
    await screen.findByTitle('Report of npm run report');
    expect(screen.queryByRole('link', { name: /^Epic ·|Open backlog/ })).not.toBeInTheDocument();
  });

  it('says No report yet when the run kept none', async () => {
    open('/runs/run-1/reports', []);

    expect(await screen.findByRole('heading', { name: 'No report yet' })).toBeInTheDocument();
    expect(screen.getByText('Run one kept no report in its checks.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the run' })).toHaveAttribute('href', '/runs/run-1');
    expect(screen.queryByTitle(/Report of/)).not.toBeInTheDocument();
  });

  it('says No report yet for a report the run does not hold', async () => {
    open('/runs/run-1/reports/9/web/0');

    expect(await screen.findByRole('heading', { name: 'No report yet' })).toBeInTheDocument();
  });
});
