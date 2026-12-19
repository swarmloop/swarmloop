import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogFigures } from '../lib/endpoints/backlog-endpoints';
import { getReadiness, getSession, listProjects, listRuns } from '../lib/endpoints/endpoints';
import { backlogFiguresView } from '../test/fixtures/backlog-figures-fixtures';
import { listRunsFrom } from '../test/fixtures/runs-page';
import { mediaWidth } from '../test/environment/viewport';
import { QueryWrapper } from '../test/render/query-wrapper';
import { DashboardShell } from './dashboard-shell';

vi.mock('../lib/endpoints/endpoints', () => ({
  getReadiness: vi.fn(),
  listRuns: vi.fn(),
  listProjects: vi.fn(),
  removeRun: vi.fn(),
  createRun: vi.fn(),
  setRunProjects: vi.fn(),
  getSession: vi.fn(),
  logout: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({ listBacklogs: vi.fn(), getBacklogFigures: vi.fn() }));
vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

const theme = createTheme({ cssVariables: true, colorSchemes: { light: true, dark: true } });

function renderShell(): void {
  render(
    <ThemeProvider theme={theme}>
      <DashboardShell>
        <p>page content</p>
      </DashboardShell>
    </ThemeProvider>,
    { wrapper: QueryWrapper },
  );
}

beforeEach(() => {
  vi.mocked(getSession).mockResolvedValue({ user: null });
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresView());
  vi.mocked(listRuns).mockImplementation(listRunsFrom([]));
  vi.mocked(listProjects).mockResolvedValue({ projects: [] });
});

describe('DashboardShell readiness', () => {
  it('shows the failing item in the header and keeps the page usable', async () => {
    vi.mocked(getReadiness).mockResolvedValue({
      items: [
        { id: 'docker', status: 'fail', line: 'docker is not running', short: 'not running', action: 'start Docker' },
      ],
      checkedAt: null,
    });
    renderShell();
    expect(await screen.findByRole('link', { name: '1 setup problem' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New run' })).not.toBeInTheDocument();
    expect(screen.getByText('page content')).toBeInTheDocument();
  });

  it('turns the runs panel + New off with the failing item action as its hover text', async () => {
    vi.mocked(getReadiness).mockResolvedValue({
      items: [
        { id: 'docker', status: 'fail', line: 'docker is not running', short: 'not running', action: 'start Docker' },
      ],
      checkedAt: null,
    });
    renderShell();

    expect(await screen.findByTitle('start Docker')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ New' })).toBeDisabled();
  });

  it('keeps the runs panel + New on when the report cannot be read', async () => {
    vi.mocked(getReadiness).mockRejectedValue(new Error('boom'));
    renderShell();
    await screen.findByText('page content');
    expect(await screen.findByRole('button', { name: '+ New' })).toBeEnabled();
  });

  it('shows Needs attention on Connections in the open account menu when a readiness item fails', async () => {
    vi.mocked(getSession).mockResolvedValue({ user: 'octocat', provider: 'github' });
    vi.mocked(getReadiness).mockResolvedValue({
      items: [
        { id: 'docker', status: 'fail', line: 'docker is not running', short: 'not running', action: 'start Docker' },
      ],
      checkedAt: null,
    });
    renderShell();
    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: /octocat/ }));

    expect(await screen.findByRole('menuitem', { name: 'Connections' })).toHaveTextContent('Needs attention');
  });

  it.each(['/', '/runs/x'])('shows the readiness status in the header on %s', async (path) => {
    window.history.pushState(null, '', path);
    vi.mocked(getReadiness).mockResolvedValue({
      items: [
        { id: 'docker', status: 'fail', line: 'docker is not running', short: 'not running', action: 'start Docker' },
      ],
      checkedAt: null,
    });
    renderShell();
    expect(await screen.findByRole('link', { name: '1 setup problem' })).toHaveAttribute('href', '/#readiness');
  });
});

describe('DashboardShell readiness at 375 px', () => {
  mediaWidth(375);

  it('has no New run button in the header, turns + New off in the drawer and shows the status there', async () => {
    vi.mocked(getReadiness).mockResolvedValue({
      items: [
        { id: 'docker', status: 'fail', line: 'docker is not running', short: 'not running', action: 'start Docker' },
      ],
      checkedAt: null,
    });
    renderShell();

    await screen.findByRole('button', { name: 'Open the list of runs' });
    expect(screen.queryByRole('button', { name: 'New run' })).not.toBeInTheDocument();
    expect(screen.queryByText('1 setup problem')).not.toBeInTheDocument();
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Open the list of runs' }));
    expect(await screen.findByText('1 setup problem')).toBeInTheDocument();
    expect(screen.getByTitle('start Docker')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ New' })).toBeDisabled();
  });
});
