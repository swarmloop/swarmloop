import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadinessProvider } from '../features/readiness';
import { Shell } from '../features/shell';
import { listBacklogs } from '../lib/endpoints/backlog-endpoints';
import { getDoneLately, getFlow, getOverview, getReadiness, listRuns } from '../lib/endpoints/endpoints';
import { activeMilestoneBacklog, summaryOf } from '../test/fixtures/backlog-fixtures';
import { emitted, receive } from '../test/environment/fake-socket';
import {
  doneItemsOf,
  mergedRun,
  overviewView,
  questionRun,
  returnsFlow,
  workingRun,
} from '../test/fixtures/overview-fixtures';
import { QueryWrapper } from '../test/render/query-wrapper';
import { listRunsFrom, runsPage } from '../test/fixtures/runs-page';
import HomePage from './page';

vi.mock('../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  listRuns: vi.fn(),
  getFlow: vi.fn(),
  getDoneLately: vi.fn(),
  getOverview: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn() }));
vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

const ready = {
  items: [{ id: 'docker' as const, status: 'ok' as const, line: 'docker is running', short: 'running', action: '' }],
  checkedAt: null,
};

function load(runs: Parameters<typeof listRunsFrom>[0]): void {
  vi.mocked(listRuns).mockImplementation(listRunsFrom(runs));
  vi.mocked(getDoneLately).mockResolvedValue(doneItemsOf(runs));
}

beforeEach(() => {
  window.localStorage.clear();
  window.innerWidth = 1440;
  window.innerHeight = 900;
  vi.mocked(getReadiness).mockResolvedValue(ready);
  vi.mocked(getOverview).mockImplementation((range) => Promise.resolve({ ...overviewView(), range }));
  vi.mocked(getFlow).mockImplementation((key) => Promise.resolve(returnsFlow(key, [])));
  vi.mocked(listBacklogs).mockResolvedValue([]);
  load([]);
});

function renderPage() {
  return render(
    <ReadinessProvider>
      <Shell onNewRun={vi.fn()}>
        <HomePage />
      </Shell>
    </ReadinessProvider>,
    { wrapper: QueryWrapper },
  );
}

const manyRuns = () => [
  ...Array.from({ length: 4 }, (_, index) => questionRun(`ask-${index}`)),
  ...Array.from({ length: 8 }, (_, index) => workingRun(`work-${index}`)),
  ...Array.from({ length: 7 }, (_, index) => mergedRun(`done-${index}`)),
];

describe('Overview page', () => {
  it('grows with its parts: at least the viewport below the app bar and no fixed height', async () => {
    renderPage();
    const root = screen.getByRole('heading', { name: 'Overview' }).parentElement?.parentElement as HTMLElement;
    expect(getComputedStyle(root).minHeight).toContain('100vh');
    expect(getComputedStyle(root).maxHeight).toBe('');
    expect(getComputedStyle(root).height).toBe('');
    await screen.findByText('shop · Checkout');
  });

  it('shows Nothing running, the New run hint and Connect with no runs', async () => {
    vi.mocked(getOverview).mockResolvedValue({ ...overviewView(), running: { runs: [], more: 0 } });
    renderPage();
    act(() => receive('runs', runsPage([], { part: 'active' })));
    expect(await screen.findByText('Nothing running')).toBeInTheDocument();
    expect(await screen.findByText('No runs yet. New run, top right, starts one.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect GitHub or GitLab' })).toBeInTheDocument();
  });

  it('shows no statistics section or chart and no agent time', async () => {
    load([...manyRuns()]);
    vi.mocked(listBacklogs).mockResolvedValue([summaryOf(activeMilestoneBacklog('shop'))]);
    renderPage();
    await screen.findByText('shop · Checkout');
    expect(screen.queryByRole('region', { name: 'Statistics' })).not.toBeInTheDocument();
    expect(screen.queryByText('Runs per day')).not.toBeInTheDocument();
    expect(screen.queryByText('Agent time')).not.toBeInTheDocument();
    expect(screen.queryByText('First-pass rate')).not.toBeInTheDocument();
  });
});
