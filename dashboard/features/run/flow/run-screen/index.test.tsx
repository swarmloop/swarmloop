import type { ReactNode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mediaWidth } from '../../../../test/environment/viewport';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getFlow,
  getStep,
  getStepEvents,
  listProjects,
  listRemote,
  skipTask,
  getSession,
} from '../../../../lib/endpoints/endpoints';
import { LiveBridgeProvider, SidePanelProvider, useSidePanel } from '../../../shell';
import { QueryWrapper } from '../../../../test/render/query-wrapper';
import { flowView, stepView, visitView } from '../../../../test/fixtures/fixtures';
import { RunScreen } from './index';

vi.mock('../../../../lib/endpoints/endpoints', () => ({
  getFlow: vi.fn(),
  getRunFiles: vi.fn(() => Promise.resolve({ images: [], attachments: [] })),
  getStep: vi.fn(),
  getStepEvents: vi.fn(),
  getRunLog: vi.fn(),
  listProjects: vi.fn(),
  listRemote: vi.fn(),
  createRun: vi.fn(),
  setRunProjects: vi.fn(),
  getSession: vi.fn(),
  resumeRun: vi.fn(),
  stopRun: vi.fn(),
  rebaseRun: vi.fn(),
  skipTask: vi.fn(),
  replayStep: vi.fn(),
}));
vi.mock('../../../../lib/live', async () => (await import('../../../../test/environment/fake-socket')).fakeLive());

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>
        <SidePanelProvider>{children}</SidePanelProvider>
      </LiveBridgeProvider>
    </QueryWrapper>
  );
}

beforeEach(() => {
  vi.mocked(getSession).mockResolvedValue({ user: 'alice' });
  vi.mocked(getStepEvents).mockResolvedValue({ events: [], next: null });
  vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'done' }));
  vi.mocked(getStep).mockResolvedValue(stepView());
  vi.mocked(listProjects).mockResolvedValue({ projects: [] });
  vi.mocked(listRemote).mockResolvedValue({
    repositories: [],
    owners: [],
    reason: null,
    allowedNames: [],
    loading: false,
    error: null,
  });
});

/** Opens the planner the way the header does, to show which backlog and task the run page named for it. */
function PlannerProbe(): React.ReactElement {
  const { panel, openPlanner } = useSidePanel();
  return (
    <>
      <button onClick={() => openPlanner()}>open planner</button>
      <p>{panel?.kind === 'planner' ? `planner of ${panel.backlog} about ${panel.about}` : 'planner closed'}</p>
    </>
  );
}

describe('RunScreen', () => {
  it('lets the planner open on the backlog and task of the run', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getFlow).mockResolvedValue(flowView({ backlog: { name: 'swarmloop', milestone: 1, task: 'b04' } }));
    render(
      <>
        <RunScreen runKey="run-1" />
        <PlannerProbe />
      </>,
      { wrapper: Wrapper },
    );
    await screen.findByText('Run one');

    await user.click(screen.getByText('open planner'));

    expect(screen.getByText('planner of swarmloop about b04')).toBeInTheDocument();
  });

  it('says at the top of the page that the run waits for a provider limit', async () => {
    const limit = { runtime: 'claude', resetsAt: '2026-11-08T21:50:00.000Z', resumesAt: '2026-11-08T21:51:00.000Z' };
    vi.mocked(getFlow).mockResolvedValue(
      flowView({
        status: 'waiting',
        state: 'waiting',
        stateReason: { code: 'RUNTIME_LIMIT', message: 'Claude hit its usage limit.', limit },
      }),
    );
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    expect(
      await screen.findByText(/^Claude hit its usage limit \(resets \d\d:\d\d\)\. The run goes on at \d\d:\d\d\.$/),
    ).toBeInTheDocument();
  });

  it('shows the current step of a run paused by a provider limit as paused, never as waiting for you', async () => {
    const user = userEvent.setup({ delay: null });
    const limit = { runtime: 'claude', resetsAt: '2026-11-08T21:50:00.000Z', resumesAt: '2026-11-08T21:51:00.000Z' };
    vi.mocked(getFlow).mockResolvedValue(
      flowView({
        status: 'waiting',
        state: 'waiting',
        stateReason: { code: 'RUNTIME_LIMIT', message: 'Claude hit its usage limit.', limit },
        phases: [
          { phase: 'implementation', steps: [{ name: 'implement', status: 'waiting', current: true, attempts: 1 }] },
        ],
      }),
    );
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    const card = await screen.findByRole('button', { name: /^implement/ });
    expect(within(card).getByTestId('PauseCircleOutlineIcon')).toBeInTheDocument();
    await user.hover(card);
    expect(await screen.findByRole('tooltip')).not.toHaveTextContent('Waiting for you');
  });

  it('links a subtask page to its parent run', async () => {
    vi.mocked(getFlow).mockResolvedValue(flowView({ parentKey: 'p-1' }));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    expect(await screen.findByRole('link', { name: 'p-1' })).toHaveAttribute('href', '/runs/p-1');
  });

  it('shows tasks after plan-improve', async () => {
    const tasks = [
      {
        id: 'a',
        index: 0,
        title: 'Add the column',
        files: ['a.ts'],
        proof: 'a.spec.ts',
        depends: [],
        status: 'merged' as const,
      },
      {
        id: 'b',
        index: 1,
        title: 'Send it',
        files: ['b.ts', 'c.ts'],
        proof: 'b.spec.ts',
        depends: [],
        status: 'blocked' as const,
      },
    ];
    vi.mocked(getFlow).mockResolvedValue(flowView({ tasks }));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    const region = await screen.findByRole('region', { name: 'Tasks' });
    await userEvent.setup({ delay: null }).click(within(region).getByRole('button', { name: /^\d+ tasks, .*merged/ }));
    expect(region).toHaveTextContent('Add the column');
    expect(region).not.toHaveTextContent('b.spec.ts');
    expect(within(region).getAllByRole('button', { name: 'Plan' })).toHaveLength(2);
  });

  it('keeps the Tasks section drawn once while the plan step is open, also while its window loads', async () => {
    const tasks = [
      { id: 'a', index: 0, title: 'Add the column', files: [], proof: 'a', depends: [], status: 'blocked' as const },
    ];
    vi.mocked(getStep).mockReturnValue(new Promise(() => {}));
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'running', currentStep: 'plan', tasks }));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    expect(await screen.findByRole('region', { name: 'Tasks' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Loading the step')).toBeInTheDocument();
    expect(screen.getAllByRole('region', { name: 'Tasks' })).toHaveLength(1);
  });

  it('shows the status line and each task status, and skips a blocked task', async () => {
    const tasks = [
      { id: 'a', index: 0, title: 'Add the column', files: [], proof: 'a', depends: [], status: 'merged' as const },
      { id: 'b', index: 1, title: 'Send it', files: [], proof: 'b', depends: [], status: 'blocked' as const },
      {
        id: 'c',
        index: 2,
        title: 'Show it',
        files: [],
        proof: 'c',
        depends: [],
        status: 'waiting' as const,
        note: 'waiting for b',
      },
    ];
    vi.mocked(getFlow).mockResolvedValue(flowView({ tasks, taskLine: '1/3 merged · 1 blocked · 1 waiting' }));
    vi.mocked(skipTask).mockResolvedValue({});
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    const region = await screen.findByRole('region', { name: 'Tasks' });
    expect(region).toHaveTextContent('3 tasks, 1 merged');
    expect(region).not.toHaveTextContent('✓');
    expect(region).toHaveTextContent('Show it');
    expect(region).toHaveTextContent('waiting for b');
    expect(within(region).getAllByRole('button', { name: 'Skip task' })).toHaveLength(1);

    const user = userEvent.setup({ delay: null });
    await user.click(within(region).getByRole('button', { name: 'Skip task' }));
    expect(skipTask).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Skip task' }));
    expect(skipTask).toHaveBeenCalledWith('run-1', 'b');
  });

  it('shows a resumed blocked subtask as running, with no Skip task on its row', async () => {
    const tasks = [
      {
        id: 'b',
        index: 0,
        title: 'Send it',
        files: [],
        proof: 'b',
        depends: [],
        status: 'running' as const,
        run: { key: 'run-1-b', state: 'working' as const, currentStep: 'implement', usd: 0, durationMs: 0 },
      },
    ];
    vi.mocked(getFlow).mockResolvedValue(flowView({ tasks, taskLine: 'Split: 1 tasks · 0 merged · 1 running' }));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    const region = await screen.findByRole('region', { name: 'Tasks' });
    expect(region).toHaveTextContent('Working');
    expect(region).not.toHaveTextContent('blocked');
    expect(within(region).queryByRole('button', { name: 'Skip task' })).not.toBeInTheDocument();
  });

  it('shows the split panel and only its own cost for the parent', async () => {
    const base = flowView();
    vi.mocked(getFlow).mockResolvedValue(
      flowView({
        metrics: { ...base.metrics, usd: 0.5 },
        taskLine: 'Split: 1 tasks · 0 merged · 1 running',
        mergeQueue: [{ id: 'a', title: 'Add the column' }],
        decisions: [{ task: 'Add the column', at: null, text: 'use UTC', taskId: 'a', item: null }],
        tasks: [
          {
            id: 'a',
            index: 0,
            title: 'Add the column',
            files: [],
            proof: 'a',
            depends: [],
            status: 'running',
            run: { key: 'run-1-a', state: 'working', currentStep: 'implement', usd: 7, durationMs: 1000 },
          },
        ],
      }),
    );
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    const region = await screen.findByRole('region', { name: 'Tasks' });
    expect(region).toHaveTextContent('1 tasks, 0 merged');
    expect(region).toHaveTextContent('Working · implement');
    expect(within(region).getByRole('region', { name: 'Merge queue' })).toBeInTheDocument();
    expect(within(region).getByRole('region', { name: 'Decisions' })).toBeInTheDocument();
    expect(screen.getByText('$0.50')).toBeInTheDocument();
  });

  it('no block without subtasks', async () => {
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Run one' });

    expect(screen.queryByRole('region', { name: 'Tasks' })).not.toBeInTheDocument();
  });

  it('shows no parent link on a run without a parent', async () => {
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Run one' });

    expect(screen.queryByText(/Subtask of/)).not.toBeInTheDocument();
  });

  it('lets the main column shrink so the page never scrolls sideways', async () => {
    const { container } = render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Run one' });

    expect(container.firstElementChild).toHaveStyle({ minWidth: '0' });
  });

  it('shows a skeleton until the flow loads, then the flow title and board', async () => {
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    expect(screen.getByLabelText('Loading the run')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Run one' })).toBeInTheDocument();
    expect(screen.getByText('implementation')).toBeInTheDocument();
  });

  it('opens the run dialog titled with the step on Run again', async () => {
    const user = userEvent.setup({ delay: null });
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    await user.click(await screen.findByRole('button', { name: /^implement/ }));
    await user.click(await screen.findByRole('button', { name: 'Run again' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'implement' })).toBeInTheDocument();
  });

  it('opens a finished run on the summary with the review report and the cost, not on the done step', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ report: '## Verdict\n\nReady to merge.' }));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    const summary = await screen.findByRole('region', { name: 'Summary' });
    expect(await within(summary).findByRole('heading', { name: 'Verdict' })).toBeInTheDocument();
    expect(summary).toHaveTextContent('Cost $0');
    expect(getStep).toHaveBeenCalledWith('run-1', 'code-review');
    expect(getStep).not.toHaveBeenCalledWith('run-1', 'done');
    expect(screen.queryByText('This step has not run.')).not.toBeInTheDocument();
  });

  it('falls back to the latest stored review report, then to a plain line', async () => {
    const document = {
      kind: 'review_report',
      attempt: 1,
      body: 'Stored report text',
      createdAt: '2026-11-08T10:00:00.000Z',
    };
    vi.mocked(getStep).mockResolvedValueOnce(stepView({ visits: [visitView({ documents: [document] })] }));
    const { unmount } = render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    expect(await screen.findByText('Stored report text')).toBeInTheDocument();
    unmount();

    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [] }));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    expect(await screen.findByText('The review report is not available.')).toBeInTheDocument();
  });

  it('shows the tasks of a finished split run once, in the summary', async () => {
    const tasks = [
      { id: 't1', index: 0, title: 'First task', files: [], proof: 'passes', depends: [], status: 'merged' as const },
    ];
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'done', tasks }));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    await screen.findByRole('region', { name: 'Summary' });
    expect(screen.getAllByRole('region', { name: 'Tasks' })).toHaveLength(1);
    expect(
      within(screen.getByRole('region', { name: 'Summary' })).getByRole('region', { name: 'Tasks' }),
    ).toBeInTheDocument();
  });

  it('opens the requirements step from the title of a finished run', async () => {
    const user = userEvent.setup({ delay: null });
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    await user.click(await screen.findByRole('button', { name: 'Run one' }));

    await waitFor(() => expect(getStep).toHaveBeenCalledWith('run-1', 'requirements'));
    expect(screen.queryByRole('region', { name: 'Summary' })).not.toBeInTheDocument();
  });

  it('opens the step the path names, and a picked step is a history entry that Back undoes', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getFlow).mockResolvedValue(
      flowView({
        status: 'running',
        currentStep: 'implement',
        phases: [
          { phase: 'planning', steps: [{ name: 'plan', status: 'done', current: false, attempts: 1 }] },
          { phase: 'implementation', steps: [{ name: 'implement', status: 'running', current: true, attempts: 0 }] },
        ],
      }),
    );
    window.history.pushState(null, '', '/runs/run-1/requirements');
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    await waitFor(() => expect(getStep).toHaveBeenCalledWith('run-1', 'requirements'));
    expect(getStep).not.toHaveBeenCalledWith('run-1', 'implement');

    await user.click(await screen.findByRole('button', { name: /^plan/ }));
    expect(window.location.pathname).toBe('/runs/run-1/plan');
    await waitFor(() => expect(getStep).toHaveBeenCalledWith('run-1', 'plan'));

    vi.mocked(getStep).mockClear();
    window.history.back();
    await waitFor(() => expect(getStep).toHaveBeenCalledWith('run-1', 'requirements'));
    expect(window.location.pathname).toBe('/runs/run-1/requirements');
  });

  it('says what failed when the run does not load, and loads it on Retry', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getFlow).mockRejectedValueOnce(new Error('server is down'));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    expect(await screen.findByText('The run could not be loaded: server is down')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('heading', { name: 'Run one' })).toBeInTheDocument();
  });

  it('titles the tab with the run title', async () => {
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    await screen.findByRole('heading', { name: 'Run one' });
    expect(document.title).toBe('Run one · swarmloop');
  });
});

describe('RunScreen conversation column', () => {
  mediaWidth(1280);

  it('stays under the flow board and next to the page of the run, on the summary and on a selected step', async () => {
    const user = userEvent.setup({ delay: null });
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    const board = await screen.findByRole('button', { name: /^implement/ });
    const column = screen.getByRole('complementary', { name: 'Conversation' });

    expect(board.compareDocumentPosition(column) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(board);
    expect(await screen.findByRole('complementary', { name: 'Conversation' })).toBe(column);
  });

  it('shows a planned run as the run page it will be: its header, the board of steps with none started, and the conversation', async () => {
    vi.mocked(getFlow).mockResolvedValue(
      flowView({
        status: 'waiting',
        state: 'waiting',
        stateReason: { code: 'NOT_STARTED', message: 'It has not started.', on: 'backlog' },
        currentStep: 'requirements',
        actions: [],
        phases: [
          { phase: 'planning', steps: [{ name: 'requirements', status: 'waiting', current: true, attempts: 0 }] },
          { phase: 'implementation', steps: [{ name: 'implement', status: 'waiting', current: false, attempts: 0 }] },
        ],
        conversation: { composer: 'plan', replying: false, entries: [], revisions: [], questions: [] },
        brief: { text: 'Do it', planned: true, instructions: [], task: null, plannerChange: null },
        dependsOn: [{ key: 'run-3', slug: 'f95', merged: false }],
      }),
    );
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    expect(await screen.findByRole('heading', { name: 'Run one' })).toBeInTheDocument();
    expect(screen.getByText(/Waiting to start · after/, { selector: 'p' })).toHaveTextContent('after f95');
    expect(screen.getByRole('button', { name: 'Brief' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^requirements/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^implement/ })).toBeInTheDocument();
    const column = screen.getByRole('complementary', { name: 'Conversation' });
    expect(within(column).getByRole('textbox')).toBeInTheDocument();
  });

  it('puts the conversation and the step window side by side in one row under the board', async () => {
    vi.mocked(getFlow).mockResolvedValue(
      flowView({
        status: 'waiting',
        state: 'waiting',
        conversation: { composer: 'plan', replying: false, entries: [], revisions: [], questions: [] },
      }),
    );
    const user = userEvent.setup({ delay: null });
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    const board = await screen.findByRole('button', { name: /^implement/ });
    await user.click(board);
    const column = await screen.findByRole('complementary', { name: 'Conversation' });
    const row = screen.getByTestId('step-row');

    expect(row).not.toContainElement(board);
    expect(row.children).toHaveLength(2);
    expect(row.children[1]).toBe(column);
    expect(row).toHaveStyle({ alignItems: 'flex-start' });
    expect(column).toHaveStyle({ alignSelf: 'flex-start' });
    expect(column).not.toHaveStyle({ marginTop: '16px' });
    expect(within(column).getByRole('textbox')).toBeInTheDocument();
  });

  it('widens the conversation over the step window, narrows it back, and keeps the choice after a reload', async () => {
    localStorage.clear();
    const user = userEvent.setup({ delay: null });
    const first = render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    const board = await screen.findByRole('button', { name: /^implement/ });
    await user.click(board);
    const row = screen.getByTestId('step-row');
    expect(row.children).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Widen' }));
    expect(row.children).toHaveLength(1);
    expect(screen.getByRole('complementary', { name: 'Conversation' })).toHaveStyle({ flex: '1 1 0%' });

    first.unmount();
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    expect(await screen.findByRole('button', { name: 'Narrow' })).toBeInTheDocument();
    expect(screen.getByTestId('step-row').children).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Narrow' }));
    await waitFor(() => expect(screen.getByTestId('step-row').children).toHaveLength(2));

    await user.click(screen.getByRole('button', { name: 'Widen' }));
    expect(screen.getByTestId('step-row').children).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: /^implement/ }));
    expect(screen.getByTestId('step-row').children).toHaveLength(2);
    localStorage.clear();
  });

  it('asks nothing through an answer form: a question is answered in the message box', async () => {
    vi.mocked(getFlow).mockResolvedValue(
      flowView({
        status: 'waiting',
        state: 'waiting',
        resume: 'need-answers',
        items: [{ kind: 'question', id: 'q1', label: 'Which database?', answer: '' }],
        conversation: {
          composer: 'plan',
          replying: false,
          entries: [],
          revisions: [],
          questions: [{ kind: 'question', id: 'q1', text: 'Which database?', answer: '' }],
        },
      }),
    );
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    expect(await screen.findByText('Question for you')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
  });
});

describe('RunScreen on a phone', () => {
  mediaWidth(375);

  it('shows a rebased run: why in the header, relaunched steps not started, the line in the timeline, no counts moved', async () => {
    const sentence = 'Rebased onto the epic after input merged';
    vi.mocked(getFlow).mockResolvedValue(
      flowView({
        status: 'running',
        currentStep: 'checks',
        phases: [
          { phase: 'implementation', steps: [{ name: 'implement', status: 'done', current: false, attempts: 1 }] },
          {
            phase: 'checks',
            steps: [
              { name: 'checks', status: 'idle', current: true, attempts: 0 },
              { name: 'commit', status: 'idle', current: false, attempts: 0 },
              { name: 'merge-request', status: 'idle', current: false, attempts: 0 },
            ],
          },
          { phase: 'ci', steps: [{ name: 'pipeline', status: 'idle', current: false, attempts: 0 }] },
        ],
        conversation: { composer: 'plan', replying: false, entries: [], revisions: [], questions: [] },
        relaunches: [
          {
            at: '2026-01-01T00:00:00.000Z',
            reason: sentence,
            phases: ['checks', 'ci'],
            steps: ['checks', 'commit', 'merge-request', 'pipeline'],
            open: true,
          },
        ],
      }),
    );
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    const user = userEvent.setup({ delay: null });
    await user.click(await screen.findByRole('button', { name: /^checks/ }));
    await user.click(await screen.findByRole('button', { name: /^Open the conversation/ }));

    expect(await screen.findByText(`${sentence} · checks and CI run again`)).toBeInTheDocument();
    expect(await screen.findByText(`${sentence}: checks and CI run again`)).toBeInTheDocument();
    const board = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
    expect(within(board('implement')).getByTestId('CheckCircleIcon')).toBeInTheDocument();
    for (const name of ['checks', 'commit', 'merge-request', 'pipeline']) {
      expect(within(board(name)).getByTestId('RadioButtonUncheckedIcon')).toBeInTheDocument();
      expect(within(board(name)).queryByText(/×/)).toBeNull();
    }
  });
});
