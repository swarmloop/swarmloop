import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowView } from '@contract/api';
import type { ConversationView, PlanChatEntry } from '@contract/backlog/plan-chat';
import {
  getConversation,
  getSession,
  getStepEvents,
  listProjects,
  listRemote,
  sendPlanChat,
  ticketKeys,
  uploadFile,
} from '../../../../../lib/endpoints/endpoints';
import { LiveBridgeProvider } from '../../../../shell';
import { flowView } from '../../../../../test/fixtures/fixtures';
import { QueryWrapper } from '../../../../../test/render/query-wrapper';
import { PlannerTab } from './planner-tab';

vi.mock('../../../../../lib/endpoints/endpoints', () => ({
  getConversation: vi.fn(),
  getSession: vi.fn(),
  getStepEvents: vi.fn(),
  sendPlanChat: vi.fn(),
  listProjects: vi.fn(),
  listRemote: vi.fn(),
  ticketKeys: vi.fn(),
  uploadFile: vi.fn(),
  createRun: vi.fn(),
}));
vi.mock('../../../../../lib/live', async () =>
  (await import('../../../../../test/environment/fake-socket')).fakeLive(),
);

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

/** The person as the shell has read it before a run page opens: the session is in the cache when the column renders. */
const entry = (key: string, role: PlanChatEntry['role'], text: string): PlanChatEntry => ({
  key,
  role,
  text,
  state: 'taken',
  at: '2026-11-15T07:11:43.444Z',
});

/** The run's flow; its conversation is what GET /runs/:key/conversation answers. */
function flowWith(conversation: Partial<ConversationView> = {}, overrides: Partial<FlowView> = {}): FlowView {
  vi.mocked(getConversation).mockResolvedValue({
    composer: 'plan',
    replying: false,
    entries: [],
    revisions: [],
    questions: [],
    ...conversation,
  });
  return flowView(overrides);
}

function planner(flow: FlowView, onChange = vi.fn(), onResume = vi.fn()) {
  return <PlannerTab flow={flow} onResume={onResume} onChange={onChange} />;
}

beforeEach(() => {
  vi.mocked(getSession).mockResolvedValue({ user: 'alice' });
  vi.mocked(getStepEvents).mockResolvedValue({ events: [], next: null });
  vi.mocked(listProjects).mockResolvedValue({ projects: [] });
  vi.mocked(listRemote).mockResolvedValue({
    repositories: [],
    owners: [],
    reason: null,
    allowedNames: [],
    loading: false,
    error: null,
  });
  vi.mocked(ticketKeys).mockResolvedValue({ keys: [] });
  vi.mocked(uploadFile).mockImplementation((_file, name) => Promise.resolve({ id: `id-${name}`, name, size: 3 }));
});

// One paste is one change event; typing it key by key re-renders the column per character.
async function pasteMessage(user: UserEvent, box: HTMLElement, text: string): Promise<void> {
  await user.click(box);
  await user.paste(text);
}

describe('PlannerTab', () => {
  it('shows a step question and its answer as one info line and not as replies of the planner', async () => {
    const at = '2026-11-15T07:11:43.444Z';
    const entries: PlanChatEntry[] = [
      {
        key: 'ask-implement-a1',
        role: 'planner',
        kind: 'question',
        from: 'implement',
        text: 'Which pagination?',
        at,
        state: 'taken',
      },
      {
        key: 'answer-ask-implement-a1',
        role: 'planner',
        kind: 'answer',
        from: 'implement',
        text: 'Cursor.',
        at,
        state: 'taken',
      },
    ];

    render(planner(flowWith({ entries })), { wrapper: Wrapper });

    expect(
      await screen.findByText('Implement asked the planner: Which pagination; the answer was: Cursor.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Reply')).not.toBeInTheDocument();
  });

  it('sends the message to the planner, clears the box and hands the new run to onChange', async () => {
    const user = userEvent.setup({ delay: null });
    const next = flowWith({ entries: [entry('m1', 'person', 'split it')] });
    vi.mocked(sendPlanChat).mockResolvedValue({ ...next, commandId: 'c-1' });
    const onChange = vi.fn();
    render(planner(flowWith(), onChange), { wrapper: Wrapper });
    const box = await screen.findByRole('textbox', { name: 'Message to the planner' });

    expect(screen.getByText('goes into the plan')).toBeInTheDocument();
    await pasteMessage(user, box, 'split it');
    await user.keyboard('{Control>}{Enter}{/Control}');

    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ ...next, commandId: 'c-1' }));
    expect(sendPlanChat).toHaveBeenCalledWith('run-1', 'split it', []);
    expect(screen.getByRole('textbox', { name: 'Message to the planner' })).toHaveValue('');
  });

  it('shows why a message was not sent', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(sendPlanChat).mockRejectedValue(new Error('the run is busy'));
    render(planner(flowWith()), { wrapper: Wrapper });

    await pasteMessage(user, await screen.findByRole('textbox', { name: 'Message to the planner' }), 'hi');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('the run is busy');
  });

  it('sends a pasted image and a dropped file as chips', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(sendPlanChat).mockResolvedValue({ ...flowWith(), commandId: 'c-1', revision: 1, state: 'working' });
    render(planner(flowWith()), { wrapper: Wrapper });
    const box = await screen.findByRole('textbox', { name: 'Message to the planner' });
    await pasteMessage(user, box, 'see');

    fireEvent.paste(box, { clipboardData: { files: [new File(['a'], 'shot.png', { type: 'image/png' })] } });
    expect(await screen.findByText('shot.png')).toBeVisible();
    fireEvent.drop(box, { dataTransfer: { files: [new File(['b'], 'log.txt')] } });
    expect(await screen.findByText('log.txt')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(sendPlanChat).toHaveBeenCalledWith('run-1', 'see', ['id-shot.png', 'id-log.txt']));
  });

  it('keeps the height of a streaming reply, so nothing shifts while it grows', async () => {
    const flow = flowWith({ replying: true }, { revision: 1 });
    const { rerender } = render(planner(flow), { wrapper: Wrapper });
    const live = await screen.findByText('The planner is replying…');
    const frame = live.closest('[aria-live]');
    expect(frame).toHaveStyle({ minHeight: '160px' });

    rerender(planner({ ...flow, revision: 2 }));
    expect(live.closest('[aria-live]')).toHaveStyle({ minHeight: '160px' });
  });

  it("gives a subtask the message box, which goes to the task's planner", async () => {
    const flow = flowWith(
      { composer: 'subtask', parentKey: 'epic-1', entries: [entry('r1', 'planner', 'Use cursors')] },
      { parentKey: 'epic-1', status: 'failed', resume: 'ready', reason: 'the check failed' },
    );
    render(planner(flow), { wrapper: Wrapper });

    expect(await screen.findByRole('textbox', { name: 'Message to the planner' })).toBeInTheDocument();
    expect(screen.getByText("goes to this task's planner")).toBeInTheDocument();
    expect(screen.queryByText(/is where the planner of this subtask is asked/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();
    expect(screen.getByText('Use cursors')).toBeInTheDocument();
  });

  it("says a merged subtask's message goes to the epic's planner", async () => {
    render(planner(flowWith({ composer: 'epic', parentKey: 'epic-1' }, { parentKey: 'epic-1', status: 'done' })), {
      wrapper: Wrapper,
    });
    expect(await screen.findByText("goes to the epic's planner")).toBeInTheDocument();
  });

  it('starts a follow-up run from a merged run, with the message and a link to this run', async () => {
    const user = userEvent.setup({ delay: null });
    render(planner(flowWith({ composer: 'follow-up' }, { status: 'done' })), { wrapper: Wrapper });

    expect(await screen.findByText('starts a follow-up run')).toBeInTheDocument();
    await pasteMessage(user, screen.getByRole('textbox', { name: 'Message to the planner' }), 'also add logging');
    await user.click(screen.getByRole('button', { name: 'Start a follow-up run' }));

    const dialog = await screen.findByRole('dialog');
    const prompt = within(dialog).getByRole('textbox', { name: /message|prompt/i });
    expect(prompt).toHaveValue(`also add logging\n\nFollow-up of run run-1: ${window.location.origin}/runs/run-1`);
    expect(sendPlanChat).not.toHaveBeenCalled();
  });

  it('shows the shape of the feed and the message box while the conversation is read, then the conversation', async () => {
    let finish: (value: ConversationView) => void = () => undefined;
    vi.mocked(getConversation).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(planner(flowView()), { wrapper: Wrapper });

    expect(screen.getByLabelText('Loading the planner')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Message to the planner' })).not.toBeInTheDocument();

    await act(async () =>
      finish({
        composer: 'plan',
        replying: false,
        entries: [entry('m1', 'person', 'split it')],
        revisions: [],
        questions: [],
      }),
    );

    expect(await screen.findByText('split it')).toBeInTheDocument();
    expect(screen.queryByLabelText('Loading the planner')).not.toBeInTheDocument();
  });

  it('shows why the read failed and reads again on Retry', async () => {
    const user = userEvent.setup({ delay: null });
    const flow = flowWith();
    vi.mocked(getConversation).mockRejectedValueOnce(new Error('the server is down'));
    render(planner(flow), { wrapper: Wrapper });

    expect(await screen.findByText(/the server is down/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('textbox', { name: 'Message to the planner' })).toBeInTheDocument();
    expect(getConversation).toHaveBeenCalledTimes(2);
  });

  it('draws the conversation of the view and reads it only once while it stays mounted', async () => {
    const flow = flowWith({ entries: [entry('m1', 'person', 'split it')] });
    const { rerender } = render(planner(flow), { wrapper: Wrapper });
    await screen.findByText('split it');

    rerender(planner({ ...flow, revision: flow.revision + 1 }));

    expect(screen.getByText('split it')).toBeInTheDocument();
    expect(getConversation).toHaveBeenCalledTimes(1);
  });

  it('leaves 16 px between the feed and the message box, so the field label touches nothing above it', async () => {
    render(planner(flowWith({ entries: [entry('m1', 'person', 'split it')] })), { wrapper: Wrapper });
    await screen.findByRole('textbox', { name: 'Message to the planner' });

    expect(screen.getByRole('log').parentElement?.parentElement).toHaveStyle({ gap: '16px' });
  });
});
