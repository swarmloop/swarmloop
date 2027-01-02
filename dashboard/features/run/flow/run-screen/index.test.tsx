import type { ComponentProps, ReactNode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mediaWidth } from '../../../../test/environment/viewport';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getConversation,
  getFlow,
  getRunTranscript,
  getStep,
  getStepEvents,
  listProjects,
  listRemote,
  skipTask,
  getSession,
} from '../../../../lib/endpoints/endpoints';
import { LiveBridgeProvider, SidePanelProvider, useSidePanel } from '../../../shell';
import { RunsListProvider } from '../../../runs';
import { emitted, receive, resetFakeSocket } from '../../../../test/environment/fake-socket';
import { QueryWrapper } from '../../../../test/render/query-wrapper';
import { flowView, stepView, transcriptPage, visitView } from '../../../../test/fixtures/fixtures';
import { stepEvent } from '../../../../test/fixtures/step-events';
import { RunScreen } from './index';

vi.mock('../../../../lib/endpoints/endpoints', () => ({
  getConversation: vi.fn(),
  getFlow: vi.fn(),
  getStep: vi.fn(),
  getStepEvents: vi.fn(),
  getRunLogPage: vi.fn(),
  getRunTranscript: vi.fn(),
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

beforeEach(() => {
  vi.mocked(getSession).mockResolvedValue({ user: 'alice' });
  vi.mocked(getConversation).mockResolvedValue({
    composer: 'plan',
    replying: false,
    entries: [],
    revisions: [],
    questions: [],
  });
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
      <p>{panel?.kind === 'planner' ? `planner about ${panel.about}` : 'planner closed'}</p>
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

    expect(screen.getByText('planner about b04')).toBeInTheDocument();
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

    expect(await screen.findByRole('link', { name: 'Epic · p-1' })).toHaveAttribute('href', '/runs/p-1');
    expect(screen.queryByText(/Subtask of/)).not.toBeInTheDocument();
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
    expect(region).toHaveTextContent('Add the column');
    expect(region).not.toHaveTextContent('b.spec.ts');
    expect(within(region).getAllByRole('button', { name: 'Plan' })).toHaveLength(2);
  });

  it('draws the Tasks section once, in the Subtasks tab, while the plan step is open', async () => {
    const tasks = [
      { id: 'a', index: 0, title: 'Add the column', files: [], proof: 'a', depends: [], status: 'blocked' as const },
    ];
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'running', currentStep: 'plan', tasks }));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    expect(await screen.findByRole('region', { name: 'Tasks' })).toBeInTheDocument();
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
    vi.mocked(skipTask).mockResolvedValue({
      key: 'run-1',
      status: 'running',
      commandId: 'c-1',
      revision: 1,
      state: 'working',
    });
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    const region = await screen.findByRole('region', { name: 'Tasks' });
    expect(region).toHaveTextContent('3 tasks1 merged · 0 running · 2 waiting');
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
    expect(region).toHaveTextContent('1 tasks0 merged · 1 running · 0 waiting');
    expect(region).toHaveTextContent('Working · implement');
    expect(within(region).getByRole('region', { name: 'Merge queue' })).toBeInTheDocument();
    expect(within(region).queryByRole('region', { name: 'Decisions' })).toBeNull();
    expect(screen.getByText('$0.50')).toBeInTheDocument();
  });

  it('no block without subtasks', async () => {
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Run one' });

    expect(screen.queryByRole('region', { name: 'Tasks' })).not.toBeInTheDocument();
  });

  it('shows no epic link on a run without a parent', async () => {
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Run one' });

    expect(screen.queryByRole('link', { name: /^Epic ·/ })).not.toBeInTheDocument();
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

  it('shows the tasks of a finished split run in the Subtasks tab, which it opens on', async () => {
    const tasks = [
      { id: 't1', index: 0, title: 'First task', files: [], proof: 'passes', depends: [], status: 'merged' as const },
    ];
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'done', tasks }));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    expect(await screen.findByRole('tab', { name: /Subtasks/, selected: true })).toBeInTheDocument();
    expect(screen.getAllByRole('region', { name: 'Tasks' })).toHaveLength(1);
    expect(screen.queryByRole('region', { name: 'Summary' })).toBeNull();
  });

  it('opens the brief tab on its Brief part from the title and keeps the chosen step', async () => {
    const user = userEvent.setup({ delay: null });
    window.history.pushState(null, '', '/runs/run-1/implement?tab=status&part=plan');
    render(<RunScreen runKey="run-1" brief={(flow) => <p>brief of {flow.key}</p>} />, { wrapper: Wrapper });

    await user.click(await screen.findByRole('button', { name: 'Run one' }));

    await waitFor(() => expect(window.location.search).toBe('?tab=brief'));
    expect(window.location.pathname).toBe('/runs/run-1/implement');
    expect(getStep).not.toHaveBeenCalledWith('run-1', 'requirements');
    expect(await screen.findByRole('tab', { name: 'Brief & plan', selected: true })).toBeInTheDocument();
    expect(await screen.findByText('brief of run-1')).toBeInTheDocument();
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

describe('RunScreen step panel', () => {
  mediaWidth(1280);

  it('puts the panel under the board with no conversation column, no Widen and nothing in between', async () => {
    window.history.pushState(null, '', '/runs/run-1');
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'running' }));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    const board = await screen.findByRole('button', { name: /^implement/ });
    const panel = (await screen.findByRole('tablist')).closest('.MuiPaper-root') as HTMLElement;

    expect(screen.queryByRole('complementary', { name: /Conversation/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Widen|Narrow/ })).toBeNull();
    // The robot strip sits under the board, so the panel's previous sibling is the strip, and the strip's is the board.
    const strip = screen.getByTestId('robot-strip');
    expect(strip.previousElementSibling).toContainElement(board);
    expect(panel.previousElementSibling).toBe(strip);
    expect(panel).toHaveStyle({ width: '100%' });
  });

  it('reads no step events when the page opens, and reads them once when Output opens', async () => {
    const user = userEvent.setup({ delay: null });
    window.history.pushState(null, '', '/runs/run-1/implement');
    vi.mocked(getFlow).mockResolvedValue(flowView({ status: 'running' }));
    vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 4, visits: [visitView()] }));
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });
    await screen.findByRole('tab', { name: 'Status', selected: true });
    await waitFor(() => expect(getStep).toHaveBeenCalledWith('run-1', 'implement'));
    expect(getStepEvents).not.toHaveBeenCalled();

    await user.click(screen.getByRole('tab', { name: /^Output/ }));
    await waitFor(() => expect(getStepEvents).toHaveBeenCalled());
    const reads = vi.mocked(getStepEvents).mock.calls.length;
    await user.click(screen.getByRole('tab', { name: 'Status' }));
    await user.click(screen.getByRole('tab', { name: /^Output/ }));

    expect(vi.mocked(getStepEvents).mock.calls).toHaveLength(reads);
    expect(window.location.search).toBe('?tab=output');
  });

  it('shows a planned run as the run page it will be: its header, the board with none started, and the planner', async () => {
    const user = userEvent.setup({ delay: null });
    window.history.pushState(null, '', '/runs/run-1');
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
        brief: { planned: true },
        dependsOn: [{ key: 'run-3', slug: 'f95', merged: false }],
      }),
    );
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    expect(await screen.findByRole('heading', { name: 'Run one' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Waiting to start' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'f95' })).toHaveAttribute('href', '/runs/run-3');
    expect(screen.queryByRole('button', { name: 'Brief' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^requirements/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^implement/ })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Planner' }));
    expect(await screen.findByRole('textbox', { name: 'Message to the planner' })).toBeInTheDocument();
  });

  it('opens a run with an open question on Planner with its count, and answers it in the message box', async () => {
    window.history.pushState(null, '', '/runs/run-1');
    vi.mocked(getFlow).mockResolvedValue(
      flowView({
        status: 'waiting',
        state: 'waiting',
        resume: 'need-answers',
        items: [{ kind: 'question', id: 'q1', label: 'Which database?', answer: '' }],
      }),
    );
    vi.mocked(getConversation).mockResolvedValue({
      composer: 'plan',
      replying: false,
      entries: [],
      revisions: [],
      questions: [{ kind: 'question', id: 'q1', text: 'Which database?', answer: '' }],
    });
    render(<RunScreen runKey="run-1" />, { wrapper: Wrapper });

    expect(await screen.findByRole('tab', { name: 'Planner 1', selected: true })).toBeInTheDocument();
    expect(await screen.findByText('Question for you')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
  });
});

describe('the tabs of the run page', () => {
  mediaWidth(1280);

  /** The queries the page has asked the server to watch under a name, in order; null is a stopped watch. */
  const watches = (name: string): unknown[] =>
    emitted.mock.calls.filter(([event]) => event === name).map(([, query]) => query);

  it('reads the page and its step, then Output once, then Planner once, and nothing when going back', async () => {
    resetFakeSocket();
    const user = userEvent.setup({ delay: null });
    vi.mocked(getFlow).mockResolvedValue(
      flowView({
        status: 'running',
        currentStep: 'implement',
        phases: [
          { phase: 'implementation', steps: [{ name: 'implement', status: 'running', current: true, attempts: 1 }] },
        ],
      }),
    );
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        visits: [visitView({ status: 'running', attemptId: 'attempt-1', model: 'claude-opus' })],
        eventsCursor: 3,
      }),
    );
    vi.mocked(getStepEvents).mockResolvedValue({
      events: [stepEvent(1, { kind: 'agent.message', text: 'Starting on the plan.', chars: 21 })],
      next: null,
    });
    vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([]));
    render(<RunScreen runKey="run-1" brief={(flow) => <p>brief of {flow.key}</p>} />, { wrapper: Wrapper });
    await screen.findByRole('tab', { name: 'Status', selected: true });
    act(() => receive('connect'));
    await waitFor(() => expect(watches('step').length).toBeGreaterThan(0));
    const stepWatches = watches('step').length;

    expect(getFlow).toHaveBeenCalledTimes(1);
    expect(getStep).toHaveBeenCalledTimes(1);
    expect(getStepEvents).not.toHaveBeenCalled();
    expect(getRunTranscript).not.toHaveBeenCalled();
    expect(getConversation).not.toHaveBeenCalled();
    expect(watches('transcript')).toEqual([]);
    expect(watches('conversation')).toEqual([]);

    await user.click(screen.getByRole('tab', { name: /^Output/ }));
    await waitFor(() =>
      expect(watches('transcript')).toEqual([{ key: 'run-1', step: 'implement', attempt: 'attempt-1' }]),
    );
    expect(getStepEvents).toHaveBeenCalledTimes(1);
    expect(getRunTranscript).toHaveBeenCalledTimes(1);
    expect(getConversation).not.toHaveBeenCalled();

    await user.click(screen.getByRole('tab', { name: /^Planner/ }));
    await waitFor(() => expect(watches('conversation')).toEqual(['run-1']));
    expect(getConversation).toHaveBeenCalledTimes(1);
    expect(getStepEvents).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('tab', { name: 'Status' }));
    await user.click(screen.getByRole('tab', { name: /^Output/ }));
    await user.click(screen.getByRole('tab', { name: /^Planner/ }));
    await user.click(screen.getByRole('tab', { name: 'Status' }));

    expect(getFlow).toHaveBeenCalledTimes(1);
    expect(getStep).toHaveBeenCalledTimes(1);
    expect(getStepEvents).toHaveBeenCalledTimes(1);
    expect(getConversation).toHaveBeenCalledTimes(1);
    expect(getRunTranscript).toHaveBeenCalledTimes(1);
    expect(watches('transcript')).toHaveLength(1);
    expect(watches('conversation')).toEqual(['run-1']);
    expect(watches('step')).toHaveLength(stepWatches);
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
    await user.click(await screen.findByRole('tab', { name: 'Planner' }));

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
