import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowView } from '@contract/api';
import { changeBacklogTask, getBacklog, getBacklogChat, getBacklogTask } from '../../lib/endpoints/backlog-endpoints';
import { getFlow, getSession } from '../../lib/endpoints/endpoints';
import { backlogChatView, backlogView, itemsPart, task, taskDetail } from '../../test/fixtures/backlog-fixtures';
import { flowView } from '../../test/fixtures/fixtures';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { receive } from '../../test/environment/fake-socket';
import { mediaWidth } from '../../test/environment/viewport';
import { LiveBridgeProvider, SidePanelHost, SidePanelProvider, useSidePanel } from '../shell';
import { BriefPanel } from './panel';

vi.mock('../../lib/endpoints/backlog-endpoints', () => ({
  getBacklog: vi.fn(),
  getBacklogChat: vi.fn(),
  getBacklogTask: vi.fn(),
  changeBacklogTask: vi.fn(),
  addBacklogTasks: vi.fn(),
}));
vi.mock('../../lib/endpoints/endpoints', () => ({ getFlow: vi.fn(), getSession: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

/** The flow's copy of the revision is older than the backlog's, so only the backlog's can be the one a write sends. */
const TASK = { backlog: 'shop', slug: 'b04', revision: 2 };

function plannedFlow(overrides: Partial<FlowView['brief']> = {}): FlowView {
  return flowView({
    key: 'run-1',
    title: 'Pay by card',
    backlog: { name: 'shop', milestone: 3 },
    brief: {
      text: 'Add the **card** form.',
      planned: true,
      instructions: [],
      task: TASK,
      plannerChange: null,
      ...overrides,
    },
  });
}

/** Opens the brief of run-1 and shows which panel is open, so a test sees where Edit sends the person. */
function Page(): ReactElement {
  const { panel, openBrief } = useSidePanel();
  return (
    <>
      <button onClick={() => openBrief('run-1')}>open brief</button>
      <p data-testid="panel">
        {panel === null
          ? 'none'
          : panel.kind === 'planner'
            ? `planner ${panel.backlog} about ${panel.about}`
            : panel.kind}
      </p>
    </>
  );
}

function show(): () => void {
  return render(
    <QueryWrapper>
      <LiveBridgeProvider>
        <SidePanelProvider>
          <Page />
          <SidePanelHost />
          <BriefPanel />
        </SidePanelProvider>
      </LiveBridgeProvider>
    </QueryWrapper>,
  ).unmount;
}

async function open(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup({ delay: null });
  await user.click(screen.getByText('open brief'));
  return user;
}

const shop = backlogView({
  name: 'shop',
  tasks: [task({ slug: 'b04', title: 'Pay by card', revision: 3 })],
});

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
  vi.mocked(getBacklog).mockResolvedValue(shop);
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView());
  vi.mocked(getBacklogTask).mockResolvedValue(
    taskDetail({ slug: 'b04', revision: 3, description: 'Add the card form.' }),
  );
});

describe('BriefPanel', () => {
  mediaWidth(1280);

  it.each([
    ['planned', plannedFlow()],
    [
      'running',
      flowView({
        key: 'run-1',
        brief: { text: 'Add the **card** form.', planned: false, instructions: [], task: null, plannerChange: null },
      }),
    ],
    [
      'finished',
      flowView({
        key: 'run-1',
        status: 'done',
        brief: { text: 'Add the **card** form.', planned: false, instructions: [], task: null, plannerChange: null },
      }),
    ],
  ])('shows the brief of a %s run as markdown at reading width', async (_kind, flow) => {
    vi.mocked(getFlow).mockResolvedValue(flow);
    show();
    await open();

    const bold = await screen.findByText('card', { selector: 'strong' });
    expect(bold).toBeInTheDocument();
    expect(getFlow).toHaveBeenCalledWith('run-1');
    expect(bold.closest('[class]')?.parentElement).toHaveStyle({ maxWidth: '80ch' });
  });

  it('lists the later instructions with their time and author', async () => {
    vi.mocked(getFlow).mockResolvedValue(
      plannedFlow({
        instructions: [
          { text: 'Use the new form', at: '2026-05-01T10:00:00.000Z', by: 'ada' },
          { text: 'Keep it small', at: '2026-05-02T10:00:00.000Z', by: null },
        ],
      }),
    );
    show();
    await open();

    expect(await screen.findByText('Use the new form')).toBeInTheDocument();
    expect(screen.getByText(/May 1.* · ada$/)).toBeInTheDocument();
    expect(screen.getByText(/^May 2/)).not.toHaveTextContent('·');
    expect(screen.getByText('Keep it small')).toBeInTheDocument();
  });

  it('saves Edit through changeBacklogTask with the revision and opens the Planner on the task', async () => {
    vi.mocked(getFlow).mockResolvedValue(plannedFlow());
    vi.mocked(changeBacklogTask).mockResolvedValue(shop);
    show();
    const user = await open();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));

    const description = await screen.findByLabelText('Description');
    expect(getBacklogTask).toHaveBeenCalledWith('shop', 'b04');
    expect(description).toHaveValue('Add the card form.');
    await user.clear(description);
    await user.type(description, 'Add the wallet form.');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(changeBacklogTask).toHaveBeenCalledWith('shop', 'b04', {
        description: 'Add the wallet form.',
        expectedRevision: 3,
      }),
    );
    await waitFor(() => expect(screen.getByTestId('panel')).toHaveTextContent('planner shop about b04'));
  });

  it('saves Edit with nothing changed and opens the Planner on the task', async () => {
    vi.mocked(getFlow).mockResolvedValue(plannedFlow());
    vi.mocked(changeBacklogTask).mockResolvedValue(shop);
    show();
    const user = await open();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await screen.findByLabelText('Description');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(changeBacklogTask).toHaveBeenCalledWith('shop', 'b04', { expectedRevision: 3 }));
    await waitFor(() => expect(screen.getByTestId('panel')).toHaveTextContent('planner shop about b04'));
  });

  it('keeps the editor open with the refusal when the task changed meanwhile', async () => {
    vi.mocked(getFlow).mockResolvedValue(plannedFlow());
    vi.mocked(changeBacklogTask).mockRejectedValue(new Error('The task changed since you opened it.'));
    show();
    const user = await open();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.type(await screen.findByLabelText('Description'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The task changed since you opened it.');
    expect(screen.getByLabelText('Description')).toBeInTheDocument();
    expect(screen.getByTestId('panel')).toHaveTextContent('brief');
  });

  it('leaves the brief unchanged and the panel open when Edit is cancelled', async () => {
    vi.mocked(getFlow).mockResolvedValue(plannedFlow());
    show();
    const user = await open();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(changeBacklogTask).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByTestId('panel')).toHaveTextContent('brief');
  });

  describe('a change by the planner', () => {
    const change = { before: 'one\ntwo', after: 'one\n2', at: '2026-05-03T09:00:00.000Z' };

    it('shows the removed and added lines', async () => {
      vi.mocked(getFlow).mockResolvedValue(plannedFlow({ plannerChange: change }));
      show();
      await open();

      expect(await screen.findByText('− two')).toHaveAttribute('data-kind', 'removed');
      expect(screen.getByText('+ 2')).toHaveAttribute('data-kind', 'added');
    });

    it('hides the diff with Keep, and keeps it hidden for the same run and change time after a remount', async () => {
      vi.mocked(getFlow).mockResolvedValue(plannedFlow({ plannerChange: change }));
      const unmount = show();
      const user = await open();
      await user.click(await screen.findByRole('button', { name: 'Keep' }));
      expect(screen.queryByText('+ 2')).not.toBeInTheDocument();
      unmount();

      show();
      await open();
      await screen.findByRole('button', { name: 'Edit' });
      expect(screen.queryByText('+ 2')).not.toBeInTheDocument();
    });

    it('shows a later change again after an earlier one was kept', async () => {
      vi.mocked(getFlow).mockResolvedValue(plannedFlow({ plannerChange: change }));
      const unmount = show();
      const user = await open();
      await user.click(await screen.findByRole('button', { name: 'Keep' }));
      unmount();

      vi.mocked(getFlow).mockResolvedValue(
        plannedFlow({ plannerChange: { ...change, at: '2026-05-04T09:00:00.000Z' } }),
      );
      show();
      await open();

      expect(await screen.findByText('+ 2')).toBeInTheDocument();
    });

    it('shows no Keep or Undo once the brief is back to what the planner started from', async () => {
      vi.mocked(getFlow).mockResolvedValue(plannedFlow({ plannerChange: { ...change, after: change.before } }));
      show();
      await open();

      await screen.findByRole('button', { name: 'Edit' });
      expect(screen.queryByRole('button', { name: 'Keep' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    });

    it('writes the description from before back with the current revision on Undo', async () => {
      vi.mocked(getFlow).mockResolvedValue(plannedFlow({ plannerChange: change }));
      vi.mocked(changeBacklogTask).mockResolvedValue(shop);
      show();
      const user = await open();
      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() =>
        expect(changeBacklogTask).toHaveBeenCalledWith('shop', 'b04', {
          description: 'one\ntwo',
          expectedRevision: 3,
        }),
      );
    });

    it('shows the refusal of a stale Undo', async () => {
      vi.mocked(getFlow).mockResolvedValue(plannedFlow({ plannerChange: change }));
      vi.mocked(changeBacklogTask).mockRejectedValue(new Error('The task changed since you opened it.'));
      show();
      const user = await open();
      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('The task changed since you opened it.');
    });
  });

  it('is read only once the run has started', async () => {
    vi.mocked(getFlow).mockResolvedValue(
      flowView({
        key: 'run-1',
        brief: {
          text: 'Add the card form.',
          planned: false,
          instructions: [],
          task: TASK,
          plannerChange: { before: 'a', after: 'b', at: '2026-05-03T09:00:00.000Z' },
        },
      }),
    );
    show();
    await open();

    expect(await screen.findByText('Add the card form.')).toBeInTheDocument();
    for (const name of ['Edit', 'Keep', 'Undo']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });
});

describe('BriefPanel at 375 px', () => {
  mediaWidth(375);

  it('opens as a full-screen sheet that the back gesture closes', async () => {
    vi.mocked(getFlow).mockResolvedValue(plannedFlow());
    show();
    await open();

    expect(await screen.findByRole('dialog', { name: 'Brief' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toHaveStyle({ minHeight: '40px' });

    act(() => window.history.back());

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Brief' })).not.toBeInTheDocument());
    expect(screen.getByTestId('panel')).toHaveTextContent('none');
  });

  it('shows the brief an event carries for its run and reads no page again', async () => {
    vi.mocked(getFlow).mockResolvedValue(plannedFlow());
    show();
    await open();
    await screen.findByText('card');

    act(() =>
      receive('backlog', {
        backlog: 'shop',
        items: itemsPart({ briefs: { 'run-1': { ...plannedFlow().brief, text: 'Add the **cash** form.' } } }),
      }),
    );

    expect(await screen.findByText('cash')).toBeInTheDocument();
    expect(getFlow).toHaveBeenCalledTimes(1);
  });
});
