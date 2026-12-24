import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowView, TaskEntry } from '@contract/api';
import type { RunBriefView } from '@contract/views/run-brief';
import { requirementsView } from '@contract/documents/requirements-view';
import {
  changeBacklogTask,
  getBacklog,
  getBacklogChat,
  getBacklogTask,
  getBacklogTaskNames,
} from '../../lib/endpoints/backlog-endpoints';
import { getBrief, getSession } from '../../lib/endpoints/endpoints';
import {
  backlogChatView,
  backlogView,
  itemsPart,
  task,
  taskDetail,
  taskName,
} from '../../test/fixtures/backlog-fixtures';
import { flowView } from '../../test/fixtures/fixtures';
import { runBrief } from '../../test/fixtures/run-fixtures';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { mediaWidth } from '../../test/environment/viewport';
import { LiveBridgeProvider, SidePanelHost, SidePanelProvider, useSidePanel } from '../shell';
import { PartsTab } from './parts-tab';

vi.mock('../../lib/endpoints/backlog-endpoints', () => ({
  getBacklog: vi.fn(),
  getBacklogChat: vi.fn(),
  getBacklogTask: vi.fn(),
  getBacklogTaskNames: vi.fn(),
  changeBacklogTask: vi.fn(),
  addBacklogTasks: vi.fn(),
}));
vi.mock('../../lib/endpoints/endpoints', () => ({ getBrief: vi.fn(), getSession: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

/** The brief's copy of the revision is older than the backlog's, so only the backlog's can be the one a write sends. */
const TASK = { backlog: 'shop', slug: 'b04', revision: 2 };

const shop = backlogView({ name: 'shop', tasks: [task({ slug: 'b04', title: 'Pay by card', revision: 3 })] });

function briefView(overrides: Partial<RunBriefView['brief']> = {}, rest: Partial<RunBriefView> = {}): RunBriefView {
  const base = runBrief('run-1');
  return {
    ...base,
    brief: {
      text: 'Add the **card** form.',
      planned: true,
      instructions: [],
      task: TASK,
      plannerChange: null,
      ...overrides,
    },
    ...rest,
  };
}

const entry = (id: string, index: number, status: TaskEntry['status'], title = `Title ${id}`): TaskEntry => ({
  id,
  index,
  title,
  files: [],
  proof: 'passes',
  depends: [],
  status,
});

/** Shows which panel is open, so a test sees where Edit sends the person. */
function Panel(): ReactElement {
  const { panel } = useSidePanel();
  return <p data-testid="panel">{panel === null ? 'none' : `planner ${panel.backlog} about ${panel.about}`}</p>;
}

function show(flow: Partial<FlowView> = {}): () => void {
  return render(
    <QueryWrapper>
      <LiveBridgeProvider>
        <SidePanelProvider>
          <Panel />
          <SidePanelHost />
          <PartsTab flow={flowView({ key: 'run-1', ...flow })} />
        </SidePanelProvider>
      </LiveBridgeProvider>
    </QueryWrapper>,
  ).unmount;
}

/** The Edit button once the task's backlog has loaded, which Edit, Keep and Undo wait for. */
async function readyEdit(): Promise<HTMLElement> {
  const edit = await screen.findByRole('button', { name: 'Edit' });
  await waitFor(() => expect(edit).toBeEnabled());
  return edit;
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  window.history.pushState(null, '', '/runs/run-1');
  vi.mocked(getSession).mockResolvedValue({ user: 'ada' });
  vi.mocked(getBacklog).mockResolvedValue(shop);
  vi.mocked(getBacklogChat).mockResolvedValue(backlogChatView());
  vi.mocked(getBacklogTask).mockResolvedValue(
    taskDetail({
      slug: 'b04',
      revision: 3,
      description: 'Add the card form.',
      task: task({ slug: 'b04', title: 'Pay by card', revision: 3 }),
    }),
  );
  vi.mocked(getBacklogTaskNames).mockResolvedValue([taskName({ slug: 'b04', title: 'Pay by card' })]);
  vi.mocked(getBrief).mockResolvedValue(briefView());
});

describe('the Brief part', () => {
  mediaWidth(1280);

  it('opens first with its line, the brief at reading width and the task chip with the backlog row revision', async () => {
    show();

    const bold = await screen.findByText('card', { selector: 'strong' });
    expect(bold.closest('[class]')?.parentElement).toHaveStyle({ maxWidth: '80ch' });
    expect(screen.getByRole('button', { name: 'Brief', pressed: true })).toBeInTheDocument();
    expect(screen.getByText('what the run was given')).toBeInTheDocument();
    expect(await screen.findByText('rev 3')).toBeInTheDocument();
    expect(screen.getByText(/shop \/ b04/)).toBeInTheDocument();
    expect(getBrief).toHaveBeenCalledWith('run-1');
  });

  it('shows a skeleton while the first read runs and the error with Retry when it failed', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getBrief).mockRejectedValueOnce(new Error('brief is gone'));
    show();
    expect(screen.getByLabelText('Loading the brief and plan')).toBeInTheDocument();

    expect(await screen.findByText(/brief is gone/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry/ }));

    expect(await screen.findByText('card', { selector: 'strong' })).toBeInTheDocument();
  });

  it('lists the later instructions with their time and author', async () => {
    vi.mocked(getBrief).mockResolvedValue(
      briefView({
        instructions: [
          { text: 'Use the new form', at: '2026-05-01T10:00:00.000Z', by: 'ada' },
          { text: 'Keep it small', at: '2026-05-02T10:00:00.000Z', by: null },
        ],
      }),
    );
    show();

    expect(await screen.findByText('Use the new form')).toBeInTheDocument();
    expect(screen.getByText(/May 1.* · ada$/)).toBeInTheDocument();
    expect(screen.getByText(/^May 2/)).not.toHaveTextContent('·');
    expect(screen.getByText('Keep it small')).toBeInTheDocument();
  });

  it('lists the tickets, pages and files of the requirements', async () => {
    const requirements = requirementsView(
      JSON.stringify({
        tickets: [{ key: 'PROJ-30', summary: 'Ship the field', url: 'https://jira.example/PROJ-30' }],
        pages: [{ title: 'Design notes', url: 'https://wiki.example/notes' }],
        files: [{ name: 'mock.png' }],
      }),
    );
    vi.mocked(getBrief).mockResolvedValue(briefView({}, { requirements }));
    show();

    expect(await screen.findByRole('link', { name: 'PROJ-30 Ship the field' })).toHaveAttribute(
      'href',
      'https://jira.example/PROJ-30',
    );
    expect(screen.getByRole('link', { name: 'Design notes' })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Files' })).getByText('mock.png')).toBeInTheDocument();
  });

  it('is read only once the run has started', async () => {
    vi.mocked(getBrief).mockResolvedValue(
      briefView({
        planned: false,
        text: 'Add the card form.',
        plannerChange: { before: 'a', after: 'b', at: '2026-05-03T09:00:00.000Z' },
      }),
    );
    show();

    expect(await screen.findByText('Add the card form.')).toBeInTheDocument();
    for (const name of ['Edit', 'Keep', 'Undo']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('saves Edit with the backlog revision, reads the brief again and opens the Planner on the task', async () => {
    vi.mocked(changeBacklogTask).mockResolvedValue(itemsPart());
    const user = userEvent.setup({ delay: null });
    show();
    await user.click(await readyEdit());

    const description = await screen.findByLabelText('Description');
    expect(description).toHaveValue('Add the card form.');
    fireEvent.change(description, { target: { value: 'Add the wallet form.' } });
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(changeBacklogTask).toHaveBeenCalledWith('shop', 'b04', {
        description: 'Add the wallet form.',
        expectedRevision: 3,
      }),
    );
    await waitFor(() => expect(screen.getByTestId('panel')).toHaveTextContent('planner shop about b04'));
    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(2));
  });

  it('writes nothing for Save with nothing changed, closes the editor and does not open the Planner', async () => {
    const user = userEvent.setup({ delay: null });
    show();
    await user.click(await readyEdit());
    await screen.findByLabelText('Description');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(changeBacklogTask).not.toHaveBeenCalled();
    expect(getBrief).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('panel')).toHaveTextContent('none');
  });

  it('keeps the editor open with the refusal when the task changed meanwhile, and Cancel leaves the brief', async () => {
    vi.mocked(changeBacklogTask).mockRejectedValue(new Error('The task changed since you opened it.'));
    const user = userEvent.setup({ delay: null });
    show();
    await user.click(await readyEdit());
    await user.type(await screen.findByLabelText('Description'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The task changed since you opened it.');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByTestId('panel')).toHaveTextContent('none');
  });

  describe('a change by the planner', () => {
    const change = { before: 'one\ntwo', after: 'one\n2', at: '2026-05-03T09:00:00.000Z' };

    beforeEach(() => {
      vi.mocked(getBrief).mockResolvedValue(briefView({ plannerChange: change }));
    });

    it('shows the removed and added lines', async () => {
      show();

      expect(await screen.findByText('− two')).toHaveAttribute('data-kind', 'removed');
      expect(screen.getByText('+ 2')).toHaveAttribute('data-kind', 'added');
    });

    it('hides the diff with Keep, also after a remount, and shows a later change again', async () => {
      const unmount = show();
      const user = userEvent.setup({ delay: null });
      await user.click(await screen.findByRole('button', { name: 'Keep' }));
      expect(screen.queryByText('+ 2')).not.toBeInTheDocument();
      unmount();

      show();
      await screen.findByRole('button', { name: 'Edit' });
      expect(screen.queryByText('+ 2')).not.toBeInTheDocument();
      unmount();

      vi.mocked(getBrief).mockResolvedValue(
        briefView({ plannerChange: { ...change, at: '2026-05-04T09:00:00.000Z' } }),
      );
      show();
      expect(await screen.findByText('+ 2')).toBeInTheDocument();
    });

    it('shows no Keep or Undo once the brief is back to what the planner started from', async () => {
      vi.mocked(getBrief).mockResolvedValue(briefView({ plannerChange: { ...change, after: change.before } }));
      show();

      await screen.findByRole('button', { name: 'Edit' });
      expect(screen.queryByRole('button', { name: 'Keep' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    });

    it('writes the description from before back with the current revision on Undo, and shows the refusal of a stale one', async () => {
      const user = userEvent.setup({ delay: null });
      vi.mocked(changeBacklogTask).mockResolvedValueOnce(itemsPart());
      show();
      await readyEdit();
      await user.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() =>
        expect(changeBacklogTask).toHaveBeenCalledWith('shop', 'b04', { description: 'one\ntwo', expectedRevision: 3 }),
      );

      vi.mocked(changeBacklogTask).mockRejectedValue(new Error('The task changed since you opened it.'));
      await user.click(await screen.findByRole('button', { name: 'Undo' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('The task changed since you opened it.');
    });
  });
});

describe('the Plan part', () => {
  mediaWidth(1280);

  const plan = {
    name: 'Run page',
    overview: 'One panel with tabs.',
    items: [
      'Header: Show one card. Show five figures. - files: a.ts - proof: a.test.ts',
      'The drawer reads nothing while closed - proof: side-panel.test.tsx',
      'Tabs: Add the tabs - files: b.ts - proof: b.test.ts',
    ],
    approved: true,
  };
  const requirements = requirementsView(JSON.stringify({ plan }));

  it('shows the item count, the name, the overview and each item with its title, sentences, files and proof', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getBrief).mockResolvedValue(briefView({}, { requirements, planRevision: null }));
    show();
    await user.click(await screen.findByRole('button', { name: /^Plan/ }));

    expect(screen.getByRole('button', { name: /^Plan\s*3$/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('what the planner made of it from the brief')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Run page' })).toBeInTheDocument();
    expect(screen.getByText('One panel with tabs.')).toBeInTheDocument();
    const first = within(screen.getAllByRole('listitem')[0]);
    expect(first.getByRole('heading', { name: 'Header' })).toBeInTheDocument();
    expect(first.getByText('Show one card.')).toBeInTheDocument();
    expect(first.getByText('Show five figures.')).toBeInTheDocument();
    expect(first.getByText('a.ts')).toBeInTheDocument();
    expect(first.getByText('a.test.ts')).toBeInTheDocument();
  });

  it('marks keep items and the items the latest revision added or changed', async () => {
    const user = userEvent.setup({ delay: null });
    const revision = {
      version: 2,
      reason: 'r',
      summary: 's',
      added: ['Tabs: Add the tabs'],
      changed: ['Header: Show one card.'],
      dropped: [],
      at: '2026-01-01T11:02:00.000Z',
    };
    vi.mocked(getBrief).mockResolvedValue(briefView({}, { requirements, planRevision: revision }));
    show();
    await user.click(await screen.findByRole('button', { name: /^Plan/ }));

    const items = screen.getAllByRole('listitem').filter((item) => item.querySelector('h4'));
    expect(within(items[0]).getByText('changed')).toBeInTheDocument();
    expect(within(items[1]).getByText('keep')).toBeInTheDocument();
    expect(within(items[2]).getByText('added')).toBeInTheDocument();
    expect(within(items[0]).queryByText('keep')).toBeNull();
  });

  it('says there is no plan yet', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getBrief).mockResolvedValue(briefView({}, { requirements: null }));
    show();
    await user.click(await screen.findByRole('button', { name: /^Plan/ }));

    expect(screen.getByText(/There is no plan yet/)).toBeInTheDocument();
  });
});

describe('the Decisions part and the part word', () => {
  mediaWidth(1280);

  const tasks = [entry('t1', 1, 'merged'), entry('t2', 2, 'running'), entry('t3', 3, 'waiting')];
  const long = 'A long decision that goes on. '.repeat(20).trim();
  const decisions = [
    { task: 'Title t1', at: '2026-05-01T08:01:00.000Z', text: 'settled one', taskId: 't1', item: 'item-a' },
    { task: 'Title t2', at: '2026-05-01T09:30:00.000Z', text: long, taskId: 't2', item: 'item-b' },
    { task: 'Plan', at: null, text: 'the plan chose', taskId: '', item: null },
  ];

  it('is for an epic only: a run without subtasks reads `part=decisions` as Brief', async () => {
    window.history.pushState(null, '', '/runs/run-1?part=decisions');
    vi.mocked(getBrief).mockResolvedValue(briefView({}, { decisions }));
    show();

    expect(await screen.findByRole('button', { name: 'Brief', pressed: true })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Decisions/ })).toBeNull();
  });

  it('groups by subtask in the order of the Subtasks tab with time, item and a two-line text that a click opens', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getBrief).mockResolvedValue(briefView({}, { decisions }));
    show({ tasks });
    await user.click(await screen.findByRole('button', { name: /^Decisions\s*3$/ }));

    expect(screen.getByText(/agreed on, for the other subtasks and the review/)).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 4 }).map((heading) => heading.textContent)).toEqual([
      'Title t2',
      'Title t1',
      'Plan',
    ]);
    const second = within(screen.getByRole('region', { name: 'Title t2' }));
    expect(second.getByText('item-b')).toBeInTheDocument();
    expect(second.getByText(/^\d\d:30$/)).toBeInTheDocument();
    const text = second.getByRole('button', { name: 'Show the whole decision' });
    expect(text).toHaveAttribute('aria-expanded', 'false');
    expect(within(text).getByText(long)).toHaveStyle({ WebkitLineClamp: '2' });
    await user.click(text);

    expect(screen.getByRole('button', { name: 'Show less of the decision' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(long)).not.toHaveStyle({ WebkitLineClamp: '2' });
  });

  it('writes the `part` word as a new history entry from the control, and reads it from the URL', async () => {
    const user = userEvent.setup({ delay: null });
    const entries = window.history.length;
    show({ tasks });
    await user.click(await screen.findByRole('button', { name: /^Plan/ }));

    expect(window.location.search).toBe('?part=plan');
    expect(window.history.length).toBe(entries + 1);
    await user.click(screen.getByRole('button', { name: 'Brief' }));
    expect(window.location.search).toBe('');

    act(() => window.history.pushState(null, '', '/runs/run-1?part=decisions'));
    expect(await screen.findByRole('button', { name: /^Decisions/, pressed: true })).toBeInTheDocument();
  });
});
