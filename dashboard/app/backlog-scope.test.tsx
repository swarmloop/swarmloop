import type { ReactNode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { usePathname } from 'next/navigation';
import { ThemeProvider } from '@mui/material/styles';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@contract/api';
import { BacklogScreen } from '../features/backlogs';
import { RunScreen } from '../features/run';
import { RunsScreen } from '../features/runs';
import { theme } from '../lib/appearance/theme';
import {
  getBacklog,
  getBacklogChat,
  getBacklogDecisions,
  getBacklogFigures,
  getBacklogSubtasks,
  getRepositoryMain,
  listBacklogs,
  sendBacklogMessage,
} from '../lib/endpoints/backlog-endpoints';
import {
  getFlow,
  getOverview,
  getReadiness,
  getSession,
  getStep,
  getStepEvents,
  listProjects,
  listRemote,
  listRuns,
} from '../lib/endpoints/endpoints';
import { fakeIntersectionObserver } from '../test/environment/intersection-observer';
import { mediaWidth } from '../test/environment/viewport';
import { backlogFiguresView } from '../test/fixtures/backlog-figures-fixtures';
import { backlogChatView, backlogView, summaryOf } from '../test/fixtures/backlog-fixtures';
import { flowView, runSummary } from '../test/fixtures/fixtures';
import { overviewScopes } from '../test/fixtures/overview-scopes';
import { listRunsFrom } from '../test/fixtures/runs-page';
import { QueryWrapper } from '../test/render/query-wrapper';
import { DashboardShell } from './dashboard-shell';
import HomePage from './page';

vi.mock('../lib/endpoints/endpoints', () => ({
  listRuns: vi.fn(),
  removeRun: vi.fn(),
  listProjects: vi.fn(),
  listRemote: vi.fn(),
  createRun: vi.fn(),
  setRunProjects: vi.fn(),
  getSession: vi.fn(),
  logout: vi.fn(),
  getReadiness: vi.fn(),
  getFlow: vi.fn(),
  getStep: vi.fn(),
  getStepEvents: vi.fn(),
  getOverview: vi.fn(),
}));
vi.mock('../lib/endpoints/backlog-endpoints', () => ({
  listBacklogs: vi.fn(),
  getBacklog: vi.fn(),
  getBacklogChat: vi.fn(),
  getBacklogDecisions: vi.fn(),
  getBacklogFigures: vi.fn(),
  getBacklogSubtasks: vi.fn(),
  getRepositoryMain: vi.fn(),
  createBacklog: vi.fn(),
  sendBacklogMessage: vi.fn(),
}));
vi.mock('../lib/live', async () => (await import('../test/environment/fake-socket')).fakeLive());

const CRM = 'inshop-crm-legacy-rewrite';
const figures = backlogFiguresView();

/** An active run of a backlog: the runs panel narrows the live list to the selected backlog by it. */
const runOf = (key: string, title: string, backlog: string): RunSummary => ({
  ...runSummary(),
  key,
  name: title,
  title,
  backlog: { name: backlog, milestone: 1 },
});

function renderApp(page: ReactNode): () => void {
  return render(
    <ThemeProvider theme={theme}>
      <QueryWrapper>
        <DashboardShell>{page}</DashboardShell>
      </QueryWrapper>
    </ThemeProvider>,
  ).unmount;
}

const panel = () => within(screen.getByText(/^Active runs/).closest('.MuiDrawer-paper') as HTMLElement);

/** The backlog's Planned and Done counts as the runs panel's footer links name them. */
function footerLinks(name: string): { planned: string; done: string } {
  const entry = figures.backlogs.find((item) => item.backlog === name);
  const { waiting, merged } = entry?.scope.all.tasks ?? { waiting: 0, merged: 0 };
  return { planned: `Planned ${waiting}`, done: `Done ${merged}` };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
  vi.mocked(getReadiness).mockResolvedValue({ items: [], changedAt: null });
  vi.mocked(getFlow).mockReset();
  vi.mocked(listProjects).mockResolvedValue({ projects: [] });
  vi.mocked(listRemote).mockResolvedValue({
    repositories: [],
    owners: [],
    reason: null,
    allowedNames: [],
    loading: false,
    error: null,
  });
  vi.mocked(listRuns).mockImplementation(
    listRunsFrom([
      runOf('crm-1', 'Sync the deal stages', CRM),
      runOf('crm-2', 'Move the contact history', CRM),
      runOf('sw-1', 'Tune the ring', 'swarmloop'),
    ]),
  );
  vi.mocked(getOverview).mockResolvedValue({ scopes: overviewScopes() });
  vi.mocked(listBacklogs).mockResolvedValue(
    figures.backlogs.map((entry) => summaryOf(backlogView({ name: entry.backlog }))),
  );
  vi.mocked(getBacklogFigures).mockResolvedValue(figures);
  vi.mocked(getBacklog).mockImplementation(async (name) => backlogView({ name, owner: 'ada' }));
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView());
  vi.mocked(getBacklogDecisions).mockResolvedValue([]);
  vi.mocked(sendBacklogMessage).mockResolvedValue(backlogChatView());
  vi.mocked(getBacklogSubtasks).mockResolvedValue([]);
  vi.mocked(getRepositoryMain).mockRejectedValue(new Error('offline'));
});

fakeIntersectionObserver();

describe('Picking a backlog in the header', () => {
  mediaWidth(1280);

  const user = userEvent.setup({ delay: null });

  async function pick(name: string): Promise<void> {
    await user.click(screen.getByRole('button', { name: new RegExp(`^(${CRM}|swarmloop)$`) }));
    await user.click(await screen.findByRole('menuitem', { name }));
  }

  it('scopes the Overview heading, progress, runs panel and its counts to the default backlog', async () => {
    window.history.pushState(null, '', '/');
    renderApp(<HomePage />);

    expect(await screen.findByText('Sales pipeline', { selector: 'h1' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Milestone progress')).toHaveTextContent('10 of 22 merged');
    expect(await panel().findByText('Sync the deal stages')).toBeInTheDocument();
    expect(panel().getByText('Move the contact history')).toBeInTheDocument();
    expect(panel().queryByText('Tune the ring')).not.toBeInTheDocument();
    expect(panel().getByRole('link', { name: footerLinks(CRM).planned })).toBeInTheDocument();
    expect(panel().getByRole('link', { name: footerLinks(CRM).done })).toBeInTheDocument();
  });

  it('scopes the Overview heading, progress, runs and counts to the backlog picked in the header, and writes the URL', async () => {
    window.history.pushState(null, '', '/');
    renderApp(<HomePage />);
    await screen.findByText('Sales pipeline', { selector: 'h1' });

    await pick('swarmloop');

    expect(window.location.search).toBe('?in=swarmloop');
    expect(await screen.findByText('One look', { selector: 'h1' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Milestone progress')).toHaveTextContent('17 of 20 merged'));
    expect(await panel().findByText('Tune the ring')).toBeInTheDocument();
    expect(panel().queryByText('Sync the deal stages')).not.toBeInTheDocument();
    expect(panel().getByRole('link', { name: footerLinks('swarmloop').planned })).toHaveAttribute(
      'href',
      '/runs?show=planned&backlog=swarmloop',
    );
    expect(panel().getByRole('link', { name: footerLinks('swarmloop').done })).toHaveAttribute(
      'href',
      '/runs?show=done&backlog=swarmloop',
    );
  });

  it('reads the in word back on a reload: the same heading, progress and runs', async () => {
    window.history.pushState(null, '', '/?in=swarmloop');
    renderApp(<HomePage />);

    expect(await screen.findByText('One look', { selector: 'h1' })).toBeInTheDocument();
    expect(await panel().findByText('Tune the ring')).toBeInTheDocument();
    expect(panel().queryByText('Sync the deal stages')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'swarmloop' })).toBeInTheDocument();
    expect(window.location.search).toBe('?in=swarmloop');
  });

  it('opens New run from + New in the runs panel', async () => {
    window.history.pushState(null, '', '/');
    renderApp(<HomePage />);
    await panel().findByText('Sync the deal stages');

    await user.click(panel().getByRole('button', { name: '+ New' }));

    expect(await screen.findByRole('dialog', { name: 'New run' })).toBeInTheDocument();
  });

  it('scopes the Backlog page and the milestones panel together on /backlogs, with the path as the URL', async () => {
    window.history.pushState(null, '', `/backlogs/${CRM}`);
    renderApp(<BacklogScreen />);

    expect(await screen.findByText('Sales pipeline', { selector: 'h1' })).toBeInTheDocument();
    expect(await screen.findByText(/^Milestones/)).toBeInTheDocument();
    expect(screen.getByLabelText('Milestone progress')).toHaveTextContent('10 of 22 merged');
    expect(await screen.findAllByRole('link', { name: /M1 · Sales pipeline/ })).not.toHaveLength(0);

    await pick('swarmloop');

    expect(window.location.pathname).toBe('/backlogs/swarmloop');
  });

  it('reads the path back on a reload of the Backlog page: the heading, the progress and the milestones panel', async () => {
    window.history.pushState(null, '', '/backlogs/swarmloop');
    renderApp(<BacklogScreen />);

    expect(await screen.findByText('One look', { selector: 'h1' })).toBeInTheDocument();
    expect(await screen.findAllByRole('link', { name: /M1 · One look/ })).not.toHaveLength(0);
    expect(screen.queryByRole('link', { name: /M1 · Sales pipeline/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Milestone progress')).toHaveTextContent('18 of 18 merged');
    expect(screen.getByRole('button', { name: 'swarmloop' })).toBeInTheDocument();
  });

  it('shows the picked backlog on a backlog page with a milestone, and takes the milestone word out of the address', async () => {
    window.history.pushState(null, '', '/backlogs/swarmloop?milestone=1');
    renderApp(<BacklogScreen />);
    expect(await screen.findByText('One look', { selector: 'h1' })).toBeInTheDocument();

    await pick(CRM);

    expect(window.location.pathname + window.location.search).toBe(`/backlogs/${CRM}`);
    expect(await screen.findByText('Sales pipeline', { selector: 'h1' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Milestone progress')).toHaveTextContent('10 of 22 merged'));
    expect(screen.getByRole('button', { name: CRM })).toBeInTheDocument();
  });

  it('keeps the Planner chat text of one backlog out of the box of the other', async () => {
    window.history.pushState(null, '', `/backlogs/${CRM}`);
    renderApp(<BacklogScreen />);
    expect(await screen.findByText('Sales pipeline', { selector: 'h1' })).toBeInTheDocument();
    await pick('swarmloop');
    expect(await screen.findByText('One look', { selector: 'h1' })).toBeInTheDocument();

    await user.click(await screen.findByRole('tab', { name: 'Planner chat' }));
    await user.type(await screen.findByRole('textbox', { name: 'Message to the planner' }), 'Plan the ring');
    await pick(CRM);
    expect(await screen.findByText('Sales pipeline', { selector: 'h1' })).toBeInTheDocument();
    await user.click(await screen.findByRole('tab', { name: 'Planner chat' }));

    expect(await screen.findByRole('textbox', { name: 'Message to the planner' })).toHaveValue('');
  });
});

/** The pages by the path, as the app's router shows them: a run's page, the Runs page, else the Overview. */
function Pages(): React.ReactElement {
  const pathname = usePathname();
  if (pathname.startsWith('/runs/')) return <RunScreen runKey="crm-1" />;
  if (pathname === '/runs') return <RunsScreen backlogs={[CRM, 'swarmloop']} />;
  return <HomePage />;
}

describe('The header on a run page, the Runs page and the pages that name no backlog', () => {
  mediaWidth(1280);

  const user = userEvent.setup({ delay: null });

  beforeEach(() => {
    vi.mocked(getFlow).mockResolvedValue(
      flowView({ key: 'crm-1', title: 'Sync the deal stages', backlog: { name: CRM, milestone: 1, task: 'b04' } }),
    );
    // The run's step reads stay pending: these cases are about the header and the lists, not the step panel.
    vi.mocked(getStep).mockReturnValue(new Promise<never>(() => undefined));
    vi.mocked(getStepEvents).mockReturnValue(new Promise<never>(() => undefined));
  });

  /** Picks the backlog in the header, from the name the header shows now. */
  async function pickFromHeader(from: string, name: string): Promise<void> {
    await user.click(await screen.findByRole('button', { name: from }));
    await user.click(await screen.findByRole('menuitem', { name }));
  }

  /** The Overview of the default backlog, with the other backlog picked in the header. */
  async function onSwarmloopOverview(): Promise<void> {
    window.history.pushState(null, '', '/');
    renderApp(<Pages />);
    await screen.findByText('Sales pipeline', { selector: 'h1' });
    await pickFromHeader(CRM, 'swarmloop');
    expect(await screen.findByText('One look', { selector: 'h1' })).toBeInTheDocument();
  }

  it("opens the Overview of the backlog picked on a run's page", async () => {
    window.history.pushState(null, '', '/runs/crm-1');
    renderApp(<Pages />);
    expect(await screen.findByRole('button', { name: CRM })).toBeInTheDocument();

    await pickFromHeader(CRM, 'swarmloop');

    expect(window.location.pathname + window.location.search).toBe('/?in=swarmloop');
    expect(await screen.findByText('One look', { selector: 'h1' })).toBeInTheDocument();
  });

  it('shows the Done runs of a backlog that is not the default with that backlog in the header', async () => {
    await onSwarmloopOverview();
    // The link is followed by the address it names: jsdom does not follow a link's navigation.
    expect(panel().getByRole('link', { name: footerLinks('swarmloop').done })).toHaveAttribute(
      'href',
      '/runs?show=done&backlog=swarmloop',
    );

    window.history.pushState(null, '', '/runs?show=done&backlog=swarmloop');

    expect(await screen.findByRole('button', { name: 'swarmloop' })).toBeInTheDocument();
    expect(panel().getByRole('link', { name: footerLinks('swarmloop').planned })).toBeInTheDocument();
    expect(panel().getByRole('link', { name: footerLinks('swarmloop').done })).toBeInTheDocument();
  });

  it('leaves the header on its backlog when All is chosen in the Runs filter', async () => {
    window.history.pushState(null, '', '/runs?show=done&backlog=swarmloop');
    renderApp(<Pages />);
    expect(await screen.findByRole('button', { name: 'swarmloop' })).toBeInTheDocument();

    await user.click(await screen.findByRole('combobox', { name: 'Backlog' }));
    await user.click(await screen.findByRole('option', { name: 'All' }));

    expect(window.location.search).toBe('?show=done');
    expect(await screen.findByRole('button', { name: 'swarmloop' })).toBeInTheDocument();
  });

  it('moves the open planner with the run and the header: its chat, name and task chip follow the selected backlog', async () => {
    window.history.pushState(null, '', '/?in=swarmloop&planner=&about=f125');
    renderApp(<Pages />);
    const chat = (): ReturnType<typeof within> => within(screen.getByRole('dialog', { name: 'Planner' }));
    expect(await chat().findByText('about f125')).toBeInTheDocument();
    const box = (): HTMLElement => chat().getByRole('textbox', { name: 'Message to the planner' });
    await user.type(box(), 'Plan the ring');

    act(() => window.history.pushState(null, '', '/runs/crm-1'));
    expect(await chat().findByText(CRM)).toBeInTheDocument();
    expect(chat().queryByText('about f125')).not.toBeInTheDocument();
    expect(box()).toHaveValue('');

    await user.click(chat().getByRole('button', { name: 'Close panel' }));
    await user.click(screen.getByRole('button', { name: /^Planner/ }));
    expect(await chat().findByText('about b04')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: CRM, hidden: true }));
    await user.click(await screen.findByRole('menuitem', { name: 'swarmloop' }));
    expect(await chat().findByText('swarmloop')).toBeInTheDocument();
    expect(chat().queryByText('about b04')).not.toBeInTheDocument();
    expect(box()).toHaveValue('Plan the ring');

    await user.click(chat().getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(sendBacklogMessage).toHaveBeenCalledWith('swarmloop', 'Plan the ring', [], expect.any(String)),
    );
  });
});
