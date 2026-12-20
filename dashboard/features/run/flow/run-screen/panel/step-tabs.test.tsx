import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowItem, TaskEntry } from '@contract/api';
import { getConversation, getStep, getStepEvents } from '../../../../../lib/endpoints/endpoints';
import { stepView, visitView } from '../../../../../test/fixtures/fixtures';
import { commandEvents } from '../../../../../test/fixtures/step-events';
import { PanelWrapper, panelProps, renderPanel } from '../../../../../test/render/panel-render';
import { StepPanel } from './step-panel';

vi.mock('../../../../../lib/endpoints/endpoints', () => ({
  getConversation: vi.fn(),
  getStep: vi.fn(),
  getStepEvents: vi.fn(),
  getRunLogPage: vi.fn(),
  getRunTranscript: vi.fn(),
  skipTask: vi.fn(),
}));
vi.mock('../../../../../lib/live', async () =>
  (await import('../../../../../test/environment/fake-socket')).fakeLive(),
);

const question: FlowItem = { kind: 'question', id: 'q', label: 'Which one?', answer: '' };
const task = (id: string, status: TaskEntry['status']): TaskEntry => ({
  id,
  index: Number(id.slice(1)),
  title: `Title ${id}`,
  files: [],
  proof: 'passes',
  depends: [],
  status,
});

/** The tab bodies in tab order: Subtasks, Status, Output, Planner, Brief & plan. */
const bodies = (): HTMLElement[] => screen.getAllByRole('tabpanel', { hidden: true });

beforeEach(() => {
  vi.mocked(getConversation).mockResolvedValue({
    composer: 'plan',
    replying: false,
    entries: [],
    revisions: [],
    questions: [],
  });
  vi.mocked(getStepEvents).mockResolvedValue({ events: [], next: null });
  vi.mocked(getStep).mockResolvedValue(
    stepView({
      descriptor: {
        name: 'implement',
        kind: 'agent',
        agent: {
          runtime: 'claude',
          model: 'claude-sonnet-5-5',
          mode: 'agent',
          tools: 'write',
          timeLimitMs: 1,
          session: 'fresh',
        },
      },
      eventsCursor: 3,
      visits: [
        visitView({ id: 1, attempt: 1, status: 'failed' }),
        visitView({ id: 2, attempt: 2, model: 'claude-sonnet-5-5', usd: 0.37, tokensIn: 2770000, tokensOut: 242 }),
      ],
    }),
  );
});

describe('the header of the step panel', () => {
  it('shows the step name and state, the attempts as buttons with no caption, and the figures on one line', async () => {
    renderPanel({ attempts: 2 });

    expect(await screen.findByRole('button', { name: '2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1' })).toBeInTheDocument();
    expect(screen.queryByText(/Attempt \d+ of \d+/)).toBeNull();
    expect(screen.getByText('implement')).toBeInTheDocument();
    expect(screen.getByText('done')).toBeInTheDocument();
    expect(screen.getByText('$0.37')).toBeInTheDocument();
    expect(screen.getByText('2,770,000 in')).toBeInTheDocument();
    expect(screen.getByText('242 out')).toBeInTheDocument();
    expect(screen.getByText(/claude-sonnet-5-5/)).toBeInTheDocument();
  });

  it('shows no step header for a run with no chosen step', () => {
    renderPanel({ step: null, flow: { status: 'running' } });

    expect(screen.getByRole('tab', { name: 'Status' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
    expect(getStep).not.toHaveBeenCalled();
  });
});

describe('the tab bar', () => {
  it('puts Subtasks first, labelled merged of all, only for a run with subtasks', () => {
    const tasks = [task('t1', 'merged'), task('t2', 'running'), task('t3', 'merged')];
    const { unmount } = renderPanel({ flow: { tasks } });

    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Subtasks2/3',
      'Status',
      'Output',
      'Planner',
      'Brief & plan',
    ]);
    unmount();

    renderPanel();
    expect(screen.queryByRole('tab', { name: /Subtasks/ })).toBeNull();
  });

  it('counts the open questions on Planner from the page items, with no read of the conversation', () => {
    renderPanel({ flow: { items: [question, { ...question, id: 'r' }] } });

    expect(screen.getByRole('tab', { name: 'Planner 2' })).toBeInTheDocument();
    expect(getStepEvents).not.toHaveBeenCalled();
  });

  it('asks for the tab that is clicked', async () => {
    const user = userEvent.setup({ delay: null });
    const { props } = renderPanel();

    await user.click(screen.getByRole('tab', { name: 'Planner' }));

    expect(props.onTab).toHaveBeenCalledWith('planner');
  });
});

describe('the tab bodies', () => {
  it('open a run with an open question on Planner and an epic on Subtasks, and take the URL tab over both', () => {
    const tasks = [task('t1', 'running')];
    const { unmount } = render(<StepPanel {...panelProps({ flow: { items: [question] } })} urlTab={null} />, {
      wrapper: PanelWrapper,
    });
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Planner');
    unmount();

    const epic = render(<StepPanel {...panelProps({ flow: { tasks } })} urlTab={null} />, { wrapper: PanelWrapper });
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Subtasks');
    epic.unmount();

    render(<StepPanel {...panelProps({ flow: { tasks, items: [question] } })} urlTab="status" />, {
      wrapper: PanelWrapper,
    });
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Status');
  });

  it('read no events on the Status tab, read them once when Output opens, and keep them for a switch back', async () => {
    const props = panelProps();
    const { rerender } = render(<StepPanel {...props} />, { wrapper: PanelWrapper });
    await screen.findByText('done');
    expect(getStepEvents).not.toHaveBeenCalled();

    vi.mocked(getStepEvents).mockResolvedValue({
      events: [...commandEvents(1, 's', { executable: 'make', exitCode: 2, actor: 'server' })],
      next: null,
    });
    rerender(<StepPanel {...props} urlTab="output" />);
    expect(await screen.findByRole('article', { name: 'Error: exit code 2' })).toBeInTheDocument();
    expect(getStepEvents).toHaveBeenCalledTimes(1);

    rerender(<StepPanel {...props} urlTab="status" />);
    rerender(<StepPanel {...props} urlTab="output" />);
    expect(screen.getByRole('article', { name: 'Error: exit code 2' })).toBeInTheDocument();
    expect(getStepEvents).toHaveBeenCalledTimes(1);
  });

  it('read no conversation on the Status tab, read it once when Planner opens, and keep it for a switch back', async () => {
    const props = panelProps();
    const { rerender } = render(<StepPanel {...props} />, { wrapper: PanelWrapper });
    await screen.findByText('done');
    expect(getConversation).not.toHaveBeenCalled();

    rerender(<StepPanel {...props} urlTab="planner" />);
    expect(await screen.findByRole('textbox', { name: 'Message to the planner' })).toBeInTheDocument();
    expect(getConversation).toHaveBeenCalledTimes(1);
    expect(getConversation).toHaveBeenCalledWith('run-1');

    rerender(<StepPanel {...props} urlTab="status" />);
    rerender(<StepPanel {...props} urlTab="planner" />);
    expect(screen.getByRole('textbox', { name: 'Message to the planner' })).toBeInTheDocument();
    expect(getConversation).toHaveBeenCalledTimes(1);
  });

  it('draw a body when its tab first opens and keep it, hidden, on a switch', async () => {
    const props = panelProps();
    const { rerender } = render(<StepPanel {...props} />, { wrapper: PanelWrapper });
    await screen.findByText('done');
    expect(bodies()[2]).toBeEmptyDOMElement();
    expect(bodies()[3]).toBeEmptyDOMElement();

    rerender(<StepPanel {...props} urlTab="output" />);
    await screen.findByRole('tab', { name: 'Output', selected: true });
    rerender(<StepPanel {...props} urlTab="planner" />);

    expect(bodies()[2]).not.toBeEmptyDOMElement();
    expect(bodies()[2]).not.toBeVisible();
    expect(bodies()[3]).toBeVisible();
    expect(bodies()[4]).toBeEmptyDOMElement();
  });

  it('start a new run with no opened tab', async () => {
    const first = panelProps();
    const { rerender } = render(<StepPanel key="run-1" {...first} urlTab="planner" />, { wrapper: PanelWrapper });
    expect(bodies()[3]).not.toBeEmptyDOMElement();

    const next = panelProps({ flow: { key: 'run-2' } });
    rerender(<StepPanel key="run-2" {...next} urlTab="status" />);

    expect(bodies()[3]).toBeEmptyDOMElement();
    await screen.findByText('done');
  });

  it('show the skeleton while the step reads, and the error with Retry when it failed', async () => {
    vi.mocked(getStep).mockReturnValue(new Promise(() => undefined));
    const { unmount } = renderPanel();
    expect(await screen.findByLabelText('Loading the step')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Status' })).toBeInTheDocument();
    unmount();

    vi.mocked(getStep).mockRejectedValue(new Error('step is gone'));
    renderPanel({ tab: 'output' });
    const output = within(bodies()[2]);
    expect(await output.findByText('step is gone')).toBeInTheDocument();
    expect(output.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('show the review report of a done run with no chosen step as the Status body', async () => {
    vi.mocked(getStep).mockResolvedValue(
      stepView({ step: 'code-review', report: 'Everything is met.', visits: [visitView()] }),
    );
    renderPanel({ step: null, flow: { status: 'done' } });

    expect(await screen.findByText('Everything is met.')).toBeInTheDocument();
    expect(screen.getByLabelText('Summary')).toBeInTheDocument();
  });
});

describe('the Subtasks and Brief & plan bodies', () => {
  const decisions = [{ task: 'Plan', at: null, text: 'use UTC', taskId: '', item: null }];
  const tasks = [task('t1', 'merged'), task('t2', 'running')];

  it('list the subtasks without the decisions', () => {
    renderPanel({ tab: 'subtasks', flow: { tasks, decisions } });

    const subtasks = within(bodies()[0]);
    expect(subtasks.getByText('1 merged · 1 running · 0 waiting')).toBeInTheDocument();
    expect(subtasks.getByText('Title t2')).toBeInTheDocument();
    expect(subtasks.queryByText('Decisions')).toBeNull();
  });

  it('show what the page draws for the run in the Brief & plan body, and nothing of the decisions of its own', async () => {
    renderPanel({ tab: 'brief', brief: (flow) => <p>Build {flow.title}.</p>, flow: { tasks, decisions, title: 'it' } });

    const brief = within(bodies()[4]);
    expect(await brief.findByText('Build it.')).toBeInTheDocument();
    expect(brief.queryByRole('region', { name: 'Decisions' })).toBeNull();
  });
});
