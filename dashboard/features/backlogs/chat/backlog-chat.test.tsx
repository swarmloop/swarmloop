import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BacklogDecisionView, BacklogView } from '@contract/backlog/backlog';
import type { BacklogChatView } from '@contract/backlog/chat';
import {
  resumeBacklogTurn,
  runBacklog,
  runBacklogTaskNow,
  runMilestone,
  sendBacklogMessage,
} from '../../../lib/endpoints/backlog-endpoints';
import { uploadFile } from '../../../lib/endpoints/endpoints';
import { localTime } from '../../../lib/format/format';
import {
  backlogChatView,
  backlogView,
  chatMessage,
  itemsPart,
  milestone,
  requirement,
  taskName,
} from '../../../test/fixtures/backlog-fixtures';
import { BacklogChat } from './backlog-chat';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({
  sendBacklogMessage: vi.fn(),
  resumeBacklogTurn: vi.fn(),
  runMilestone: vi.fn(),
  runBacklog: vi.fn(),
  runBacklogTaskNow: vi.fn(),
}));
vi.mock('../../../lib/endpoints/endpoints', () => ({ uploadFile: vi.fn() }));

const onItems = vi.fn();
const part = itemsPart({ lastDecisionId: 3 });
const onChat = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(uploadFile).mockImplementation((_file, name) => Promise.resolve({ id: `id-${name}`, name, size: 3 }));
});

function show(
  chat: BacklogChatView,
  view: BacklogView = backlogView(),
  login: string | null = 'ada',
  decisions: BacklogDecisionView[] = [],
): void {
  render(<BacklogChat view={view} chat={chat} decisions={decisions} login={login} onItems={onItems} onChat={onChat} />);
}

/** A backlog that proposes M4 and M5, each with a planner message that offers it. */
function proposals(): { view: BacklogView; chat: BacklogChatView } {
  const view = backlogView({
    milestones: [
      milestone({ number: 4, title: 'Refunds', goal: 'A shopper can get money back', status: 'proposed' }),
      milestone({ number: 5, title: 'Gifts', goal: 'A shopper can send a gift', status: 'proposed' }),
    ],
    requirements: [
      requirement({ ref: 'M4.R1', milestone: 4, text: 'A refund returns the money' }),
      requirement({ ref: 'M5.R1', milestone: 5, text: 'A gift has a card' }),
    ],
    tasks: [],
  });
  const chat = backlogChatView({
    tasks: [taskName({ slug: 'refund-form', title: 'Refund form', milestone: 4 })],
    messages: [
      chatMessage({
        id: 1,
        author: 'planner',
        text: 'Here is M4.',
        proposes: 4,
        createdAt: '2026-01-01T10:00:00.000Z',
      }),
      chatMessage({ id: 2, author: 'planner', text: 'And M5.', proposes: 5, createdAt: '2026-01-01T10:01:00.000Z' }),
    ],
  });
  return { view, chat };
}

describe('BacklogChat proposals', () => {
  it('shows the first proposed milestone as a question with both actions, each one click', async () => {
    const user = userEvent.setup({ delay: null });
    const { view, chat } = proposals();
    vi.mocked(runMilestone).mockResolvedValue(part);
    vi.mocked(runBacklog).mockResolvedValue(part);
    show(chat, view);

    expect(screen.getAllByText('Question for you')).toHaveLength(2);
    expect(screen.getByText('A shopper can get money back')).toBeInTheDocument();
    expect(screen.getByText('A refund returns the money')).toBeInTheDocument();
    expect(screen.getByText('Refund form')).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: /Run (M\d+|backlog)/ });
    expect(buttons.map((button) => button.textContent)).toEqual(['Run M4', 'Run backlog', 'Run M5']);

    await user.click(buttons[0]);
    await user.click(buttons[1]);

    expect(runMilestone).toHaveBeenCalledWith('swarmloop', 4);
    expect(runBacklog).toHaveBeenCalledWith('swarmloop');
    await waitFor(() => expect(onItems).toHaveBeenCalledTimes(2));
  });

  it('offers only Run milestone under a later proposal, and nothing to anyone but the owner', () => {
    const { view, chat } = proposals();
    show(chat, view, 'bob');

    expect(screen.queryByRole('button', { name: /Run / })).not.toBeInTheDocument();
  });

  it('shows a refusal of Run milestone as an alert', async () => {
    const user = userEvent.setup({ delay: null });
    const { view, chat } = proposals();
    vi.mocked(runMilestone).mockRejectedValue(new Error('Another milestone is active'));
    show(chat, view);

    await user.click(screen.getAllByRole('button', { name: 'Run M4' })[0]);

    expect(await screen.findByRole('alert')).toHaveTextContent('Another milestone is active');
  });
});

describe('BacklogChat offered starts', () => {
  const offered = (offers: BacklogChatView['messages'][number]['offers']): BacklogChatView =>
    backlogChatView({ messages: [chatMessage({ id: 1, author: 'planner', text: 'It is ready.', offers })] });

  it('puts Run milestone and Run backlog under a plain message that offers a proposed milestone', async () => {
    const user = userEvent.setup({ delay: null });
    const view = backlogView({ milestones: [milestone({ number: 1, status: 'proposed' })], tasks: [] });
    vi.mocked(runMilestone).mockResolvedValue(part);
    show(offered([{ milestone: 1 }]), view);

    expect(screen.getByText('It is ready.')).toBeInTheDocument();
    expect(screen.queryByText('Question for you')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Run / }).map((button) => button.textContent)).toEqual([
      'Run M1',
      'Run backlog',
    ]);

    await user.click(screen.getByRole('button', { name: 'Run M1' }));

    expect(runMilestone).toHaveBeenCalledWith('swarmloop', 1);
    await waitFor(() => expect(onItems).toHaveBeenCalledWith(part));
  });

  it('shows one Run M<n> and Run backlog under a message that proposes and offers the same milestone', () => {
    const view = backlogView({ milestones: [milestone({ number: 1, status: 'proposed' })], tasks: [] });
    show(
      backlogChatView({
        messages: [
          chatMessage({
            id: 1,
            author: 'planner',
            text: 'It is ready.',
            proposes: 1,
            offers: [{ milestone: 1 }],
          }),
        ],
      }),
      view,
    );

    expect(screen.getAllByRole('button', { name: /Run / }).map((button) => button.textContent)).toEqual([
      'Run M1',
      'Run backlog',
    ]);
  });

  it('puts Run <task title> under a message that offers an idle task, and a click runs it now', async () => {
    const user = userEvent.setup({ delay: null });
    // The task is only in the chat's names: the page's view holds none of its tasks.
    const names = [taskName({ slug: 'add-login', title: 'Add login', status: 'waiting', milestone: null })];
    vi.mocked(runBacklogTaskNow).mockResolvedValue(part);
    show({ ...offered([{ task: 'add-login' }]), tasks: names }, backlogView({ tasks: [] }));

    await user.click(screen.getByRole('button', { name: 'Run Add login' }));

    expect(runBacklogTaskNow).toHaveBeenCalledWith('swarmloop', 'add-login');
    await waitFor(() => expect(onItems).toHaveBeenCalledWith(part));
  });

  it('shows no button to a person who is not the owner, and none for an offer that is no longer live', () => {
    const view = backlogView({ milestones: [milestone({ number: 1, status: 'proposed' })], tasks: [] });
    show(offered([{ milestone: 1 }]), view, 'bob');
    expect(screen.queryByRole('button', { name: /Run / })).not.toBeInTheDocument();
  });

  it('shows no button once the offered milestone started', () => {
    show(offered([{ milestone: 1 }]), backlogView({ milestones: [milestone({ number: 1, status: 'active' })] }));
    expect(screen.queryByRole('button', { name: /Run / })).not.toBeInTheDocument();
  });
});

describe('BacklogChat turns and lines', () => {
  it('shows a failed turn as a card whose Resume resumes it', async () => {
    const user = userEvent.setup({ delay: null });
    const next = backlogChatView({ lastTurn: { status: 'running', reason: '', nextTryAt: null } });
    vi.mocked(resumeBacklogTurn).mockResolvedValue(next);
    show(backlogChatView({ lastTurn: { status: 'failed', reason: 'The model refused', nextTryAt: null } }));

    expect(screen.getByRole('region', { name: 'Problem' })).toHaveTextContent('The model refused');
    await user.click(screen.getByRole('button', { name: 'Resume' }));

    expect(resumeBacklogTurn).toHaveBeenCalledWith('swarmloop');
    await waitFor(() => expect(onChat).toHaveBeenCalledWith(next));
  });

  it('shows the next try of a waiting turn in local time, without an ISO time', () => {
    const at = '2026-01-01T10:30:00.000Z';
    show(backlogChatView({ lastTurn: { status: 'waiting', reason: 'The usage limit is reached.', nextTryAt: at } }));

    const local = new Intl.DateTimeFormat('en-GB', { timeStyle: 'short' }).format(new Date(at));
    expect(screen.getByText(`The usage limit is reached. The planner tries again at ${local}.`)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/\d{4}-\d{2}-\d{2}T/);
  });

  it('shows info and refused messages and a by-hand action as info lines, and no JSON', () => {
    show(
      backlogChatView({
        events: [
          {
            kind: 'action',
            facts: { action: 'skip task', who: 'ada', task: 'pay-by-card' },
            at: '2026-01-01T10:02:00.000Z',
          },
        ],
        tasks: [taskName()],
        messages: [
          chatMessage({
            id: 1,
            author: 'planner',
            kind: 'info',
            text: 'Run 7 asked for you.',
            createdAt: '2026-01-01T10:00:00.000Z',
          }),
          chatMessage({
            id: 2,
            author: 'planner',
            kind: 'refused',
            text: 'I dropped a task.',
            createdAt: '2026-01-01T10:01:00.000Z',
          }),
        ],
      }),
    );

    const log = screen.getByRole('log');
    expect(within(log).getByText('Run 7 asked for you.')).toBeInTheDocument();
    expect(within(log).getByText('I dropped a task.')).toBeInTheDocument();
    expect(within(log).getByText('ada skipped “Pay by card”.')).toBeInTheDocument();
    expect(log).not.toHaveTextContent(/[{}]|"facts"|pay-by-card/);
  });

  it('shows a decision as one small grey line among the messages', () => {
    const view = backlogView();
    show(
      backlogChatView({ messages: [chatMessage({ id: 1, text: 'Hi', createdAt: '2026-01-01T10:00:00.000Z' })] }),
      view,
      'ada',
      [{ id: 1, text: 'Use cards only', who: 'ada', saidBy: 'planner', at: '2026-01-01T10:05:00.000Z' }],
    );

    const line = screen.getByText('planner decided: Use cards only');
    expect(line).toHaveClass('MuiTypography-caption');
    expect(line).toHaveStyle({ color: 'rgba(0, 0, 0, 0.6)' });
  });

  it('shows the images of an info line that passes a question on, and opens one full size', async () => {
    const files = [
      { id: 'home.png', name: 'home.png', size: 3, path: '/files/backlog-message-1/attachments/home.png' },
    ];
    show(
      backlogChatView({
        messages: [
          chatMessage({
            id: 1,
            author: 'planner',
            kind: 'info',
            text: 'Run 7 asks you to approve a mockup.',
            attachments: files,
          }),
        ],
      }),
    );

    expect(screen.getByText('Run 7 asks you to approve a mockup.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'home.png' }));
    expect(
      within(screen.getByRole('dialog', { name: 'home.png' })).getByRole('img', { name: 'home.png' }),
    ).toHaveAttribute('src', '/swarmloop-api/files/backlog-message-1/attachments/home.png');
  });

  it('shows a picture of a chat line by its words, not its file name', async () => {
    const files = [
      {
        id: 'home.png',
        name: 'home.png',
        size: 3,
        path: '/files/backlog-message-1/attachments/home.png',
        label: 'Now: Home, phone, dark',
      },
    ];
    show(backlogChatView({ messages: [chatMessage({ id: 1, author: 'planner', kind: 'info', attachments: files })] }));

    expect(screen.queryByRole('button', { name: 'home.png' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Now: Home, phone, dark' }));
    expect(screen.getByRole('dialog', { name: 'Now: Home, phone, dark' })).toBeInTheDocument();
  });

  it('ends the feed with a thinking row and its start time while the planner works, and has no caption', () => {
    const startedAt = '2026-01-01T10:00:00.000Z';
    const { rerender } = render(
      <BacklogChat view={backlogView()} chat={backlogChatView()} login="ada" onItems={onItems} onChat={onChat} />,
    );
    expect(screen.queryByText('The planner is thinking…')).not.toBeInTheDocument();

    rerender(
      <BacklogChat
        view={backlogView()}
        chat={backlogChatView({ lastTurn: { status: 'running', reason: '', nextTryAt: null, startedAt } })}
        login="ada"
        onItems={onItems}
        onChat={onChat}
      />,
    );

    const feed = screen.getByRole('log');
    expect(feed.lastElementChild).toHaveTextContent('The planner is thinking…');
    expect(feed.lastElementChild).toHaveTextContent(`Started at ${localTime(startedAt)}`);
    expect(screen.queryByText('The planner is working on your messages…')).not.toBeInTheDocument();
  });

  it('says on each of the person’s messages whether it waits, is read or is answered, and nothing on the planner’s', () => {
    show(
      backlogChatView({
        messages: [
          chatMessage({ id: 1, text: 'one', state: 'answered', createdAt: '2026-01-01T10:00:00.000Z' }),
          chatMessage({ id: 2, author: 'planner', text: 'reply', createdAt: '2026-01-01T10:01:00.000Z' }),
          chatMessage({ id: 3, text: 'two', state: 'read', createdAt: '2026-01-01T10:02:00.000Z' }),
          chatMessage({ id: 4, text: 'three', state: 'waiting', createdAt: '2026-01-01T10:03:00.000Z' }),
        ],
      }),
    );

    const log = screen.getByRole('log');
    expect(
      within(log)
        .getAllByText(/^(Waiting|Read|Answered)$/)
        .map((node) => node.textContent),
    ).toEqual(['Answered', 'Read', 'Waiting']);
    expect(log).not.toHaveTextContent('Pending');
  });
});

describe('BacklogChat files', () => {
  it("opens a message's image full size and offers its other files as downloads", async () => {
    const files = [
      { id: 'shot.png', name: 'shot.png', size: 3, path: '/files/backlog-message-1/attachments/shot.png' },
      { id: 'notes.pdf', name: 'notes.pdf', size: 3, path: '/files/backlog-message-1/attachments/notes.pdf' },
    ];
    show(backlogChatView({ messages: [chatMessage({ attachments: files })] }));

    expect(screen.getByRole('link', { name: 'notes.pdf' })).toHaveAttribute(
      'href',
      '/swarmloop-api/files/backlog-message-1/attachments/notes.pdf',
    );
    await userEvent.click(screen.getByRole('button', { name: 'shot.png' }));
    expect(
      within(screen.getByRole('dialog', { name: 'shot.png' })).getByRole('img', { name: 'shot.png' }),
    ).toHaveAttribute('src', '/swarmloop-api/files/backlog-message-1/attachments/shot.png');
  });
});

describe('BacklogChat message box', () => {
  it('sends a message with its file id, clears the box and shows the file name', async () => {
    const user = userEvent.setup({ delay: null });
    const sent = backlogChatView({
      messages: [chatMessage({ text: 'See the file', attachments: [{ id: 'id-a.txt', name: 'a.txt', size: 3 }] })],
    });
    vi.mocked(sendBacklogMessage).mockResolvedValue(sent);
    const view = backlogView();
    const { rerender } = render(
      <BacklogChat
        view={view}
        chat={backlogChatView({ messages: [] })}
        login="ada"
        onItems={onItems}
        onChat={onChat}
      />,
    );
    const box = screen.getByRole('textbox', { name: 'Message to the planner' });
    await user.type(box, 'See the file');
    fireEvent.drop(box, { dataTransfer: { files: [new File(['abc'], 'a.txt')] } });
    await screen.findByText('a.txt');

    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(onChat).toHaveBeenCalledWith(sent));
    expect(sendBacklogMessage).toHaveBeenCalledWith('swarmloop', 'See the file', ['id-a.txt'], expect.any(String));
    expect(screen.getByRole('textbox', { name: 'Message to the planner' })).toHaveValue('');
    expect(screen.queryByText('a.txt')).not.toBeInTheDocument();

    rerender(<BacklogChat view={view} chat={sent} login="ada" onItems={onItems} onChat={onChat} />);
    expect(screen.getByText('a.txt')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'a.txt' })).not.toBeInTheDocument();
  });

  it('takes no focus when it opens and none after a send puts a new box in its place', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(sendBacklogMessage).mockResolvedValue(backlogChatView());
    show(backlogChatView({ messages: [] }));
    expect(screen.getByRole('textbox', { name: 'Message to the planner' })).not.toHaveFocus();

    await user.click(screen.getByRole('textbox', { name: 'Message to the planner' }));
    await user.paste('Split it');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(onChat).toHaveBeenCalled());
    const next = screen.getByRole('textbox', { name: 'Message to the planner' });
    expect(next).toHaveValue('');
    expect(next).not.toHaveFocus();
  });

  it('tells someone other than the owner who writes, and shows no message box', () => {
    show(backlogChatView(), backlogView(), 'bob');

    expect(screen.getByText('Only ada writes to this planner.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('carries a removable chip for the task and sends About <slug>: <text> while it stays', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(sendBacklogMessage).mockResolvedValue(backlogChatView());
    render(
      <BacklogChat
        view={backlogView()}
        chat={backlogChatView()}
        login="ada"
        about="b04"
        onItems={onItems}
        onChat={onChat}
      />,
    );
    expect(screen.getByText('about b04')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Chat' })).toHaveStyle({ gap: '16px' });
    expect(screen.getByText('about b04').parentElement?.parentElement).toHaveStyle({ marginBottom: '8px' });

    fireEvent.change(screen.getByRole('textbox', { name: 'Message to the planner' }), {
      target: { value: 'Split it' },
    });
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(onChat).toHaveBeenCalled());
    expect(sendBacklogMessage).toHaveBeenCalledWith('swarmloop', 'About b04: Split it', [], expect.any(String));
  });

  it('sends the text unchanged once the chip is removed, and shows no chip without a task', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(sendBacklogMessage).mockResolvedValue(backlogChatView());
    render(
      <BacklogChat
        view={backlogView()}
        chat={backlogChatView()}
        login="ada"
        about="b04"
        onItems={onItems}
        onChat={onChat}
      />,
    );
    await user.click(within(screen.getByText('about b04').parentElement as HTMLElement).getByTestId('CancelIcon'));
    expect(screen.queryByText('about b04')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message to the planner' }), {
      target: { value: 'Split it' },
    });
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(sendBacklogMessage).toHaveBeenCalledWith('swarmloop', 'Split it', [], expect.any(String)),
    );
  });

  it('does not offer the sent text to a box shown again while the send is pending, and keeps text typed in it', async () => {
    const user = userEvent.setup({ delay: null });
    const drafts = new Map<string, string>();
    let answer: (chat: BacklogChatView) => void = () => undefined;
    vi.mocked(sendBacklogMessage).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { unmount } = render(
      <BacklogChat
        view={backlogView()}
        chat={backlogChatView()}
        login="ada"
        drafts={drafts}
        onItems={onItems}
        onChat={onChat}
      />,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Message to the planner' }), {
      target: { value: 'Split it' },
    });
    await user.click(screen.getByRole('button', { name: 'Send' }));
    unmount();

    const shownAgain = render(
      <BacklogChat
        view={backlogView()}
        chat={backlogChatView()}
        login="ada"
        drafts={drafts}
        onItems={onItems}
        onChat={onChat}
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Message to the planner' })).toHaveValue('');
    fireEvent.change(screen.getByRole('textbox', { name: 'Message to the planner' }), {
      target: { value: 'Ship it' },
    });
    answer(backlogChatView());
    await waitFor(() => expect(onChat).toHaveBeenCalled());
    expect(screen.getByRole('textbox', { name: 'Message to the planner' })).toHaveValue('Ship it');
    shownAgain.unmount();

    render(
      <BacklogChat
        view={backlogView()}
        chat={backlogChatView()}
        login="ada"
        drafts={drafts}
        onItems={onItems}
        onChat={onChat}
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Message to the planner' })).toHaveValue('Ship it');
  });

  it('keeps the draft when the send fails, and starts the box of that backlog with it', async () => {
    const user = userEvent.setup({ delay: null });
    const drafts = new Map<string, string>();
    vi.mocked(sendBacklogMessage).mockRejectedValue(new Error('The planner is offline'));
    const { unmount } = render(
      <BacklogChat
        view={backlogView()}
        chat={backlogChatView()}
        login="ada"
        drafts={drafts}
        onItems={onItems}
        onChat={onChat}
      />,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Message to the planner' }), {
      target: { value: 'Split it' },
    });
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The planner is offline');
    unmount();

    render(
      <BacklogChat
        view={backlogView()}
        chat={backlogChatView()}
        login="ada"
        drafts={drafts}
        onItems={onItems}
        onChat={onChat}
      />,
    );
    expect(screen.getByRole('textbox', { name: 'Message to the planner' })).toHaveValue('Split it');
  });
});
