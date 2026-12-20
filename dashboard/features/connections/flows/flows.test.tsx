import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSignIn, saveIntegration, sendSignInCode, startSignIn } from '../../../lib/endpoints/endpoints';
import { connectionCard, signInView } from '../../../test/fixtures/fixtures';
import { receive } from '../../../test/environment/fake-socket';
import { mediaWidth } from '../../../test/environment/viewport';
import { LiveBridgeProvider } from '../../shell';
import { ConnectionCard } from '../connection-card';
import { FlowDialog } from './flow-dialog';
import { RedirectFlow } from './redirect-flow';

vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());
vi.mock('../../../lib/endpoints/endpoints', () => ({
  saveIntegration: vi.fn(),
  startSignIn: vi.fn(),
  getSignIn: vi.fn(),
  sendSignInCode: vi.fn(),
  testIntegration: vi.fn(),
  disconnectIntegration: vi.fn(),
}));

const card = connectionCard();
const [cliFlow, secretFlow] = card.flows;
const formFlow = {
  kind: 'form' as const,
  label: 'Connect Jira',
  helpUrl: 'https://id.atlassian.com/tokens',
  fields: [
    { name: 'url', label: 'Site URL', secret: false },
    { name: 'token', label: 'API token', secret: true },
  ],
};

function open(
  flow: (typeof card.flows)[number],
  onSaved = vi.fn(),
  onClose = vi.fn(),
): { onSaved: () => void; onClose: () => void } {
  render(
    <LiveBridgeProvider>
      <FlowDialog card={card} flow={flow} onSaved={onSaved} onClose={onClose} />
    </LiveBridgeProvider>,
  );
  return { onSaved, onClose };
}

beforeEach(() => {
  vi.mocked(saveIntegration).mockReset();
  vi.mocked(startSignIn).mockReset();
  vi.mocked(getSignIn).mockReset();
  vi.mocked(sendSignInCode).mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('flow dialogs', () => {
  it('secret flow saves the pasted key and closes', async () => {
    vi.mocked(saveIntegration).mockResolvedValue(card);
    const { onSaved, onClose } = open(secretFlow);
    const input = screen.getByLabelText('API key');
    expect(input).toHaveAttribute('type', 'password');
    await userEvent.setup({ delay: null }).type(input, 'sk-123');
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Save' }));

    expect(saveIntegration).toHaveBeenCalledWith('claude', { apiKey: 'sk-123' });
    expect(onSaved).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('form flow sends every named field and shows the token-page link', async () => {
    vi.mocked(saveIntegration).mockResolvedValue(card);
    open(formFlow);
    expect(screen.getByRole('link', { name: /token is made/ })).toHaveAttribute(
      'href',
      'https://id.atlassian.com/tokens',
    );
    await userEvent.setup({ delay: null }).type(screen.getByLabelText('Site URL'), 'https://acme.atlassian.net');
    await userEvent.setup({ delay: null }).type(screen.getByLabelText('API token'), 'tok');
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Save' }));

    expect(saveIntegration).toHaveBeenCalledWith('claude', { url: 'https://acme.atlassian.net', token: 'tok' });
  });

  it("a failed save shows the provider's message and stays open", async () => {
    vi.mocked(saveIntegration).mockRejectedValue(new Error('Anthropic answered 401'));
    const { onClose } = open(secretFlow);
    await userEvent.setup({ delay: null }).type(screen.getByLabelText('API key'), 'bad');
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Anthropic answered 401')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText('API key')).toHaveValue('bad');
  });

  it('Claude dialog shows the link and the code field and finishes on success', async () => {
    vi.mocked(startSignIn).mockResolvedValue(signInView({ state: 'code', link: 'https://claude.test/auth' }));
    vi.mocked(sendSignInCode).mockResolvedValue(signInView({ state: 'done' }));
    const { onSaved, onClose } = open(cliFlow);

    expect(await screen.findByRole('link', { name: 'Open the sign-in page' })).toHaveAttribute(
      'href',
      'https://claude.test/auth',
    );
    await userEvent.setup({ delay: null }).type(screen.getByLabelText('Code'), 'abc');
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Send code' }));

    expect(sendSignInCode).toHaveBeenCalledWith('claude', 'session-1', 'abc');
    expect(onSaved).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("a failed sign-in shows the provider's message", async () => {
    vi.mocked(startSignIn).mockResolvedValue(signInView({ state: 'failed', message: 'the code was wrong' }));
    open(cliFlow);

    expect(await screen.findByText('the code was wrong')).toBeInTheDocument();
  });

  it('Codex dialog shows the code and link, with progress, and reads nothing while it waits', async () => {
    vi.useFakeTimers();
    vi.mocked(startSignIn).mockResolvedValue(
      signInView({ state: 'waiting', code: 'ABCD-1234', link: 'https://chatgpt.test/device' }),
    );
    open({ ...cliFlow, kind: 'device-code' });
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(screen.getByText('ABCD-1234')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the sign-in page' })).toHaveAttribute(
      'href',
      'https://chatgpt.test/device',
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(getSignIn).not.toHaveBeenCalled();
  });

  it('the device-code flow finishes when a part says done, with no poll', async () => {
    vi.useFakeTimers();
    vi.mocked(startSignIn).mockResolvedValue(signInView({ state: 'waiting', code: 'ABCD-1234' }));
    const { onSaved, onClose } = open({ ...cliFlow, kind: 'device-code' });
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() =>
      receive('signIn', { id: 'claude', session: 'session-1', part: { changed: { state: 'done' }, removed: [] } }),
    );

    expect(onSaved).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    expect(getSignIn).not.toHaveBeenCalled();
  });

  it('the CLI flow shows the link from a part and finishes on a part that says done', async () => {
    vi.mocked(startSignIn).mockResolvedValue(signInView({ state: 'waiting', link: 'https://claude.test/first' }));
    const { onSaved } = open(cliFlow);
    await screen.findByRole('link', { name: 'Open the sign-in page' });
    const part = (changed: object) => ({ id: 'claude', session: 'session-1', part: { changed, removed: [] } });
    act(() => receive('signIn', part({ state: 'code', link: 'https://claude.test/auth' })));
    expect(await screen.findByLabelText('Code')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the sign-in page' })).toHaveAttribute(
      'href',
      'https://claude.test/auth',
    );
    act(() => receive('signIn', part({ state: 'done' })));
    expect(onSaved).toHaveBeenCalled();
    expect(getSignIn).not.toHaveBeenCalled();
  });

  it("ignores another session's part", async () => {
    vi.mocked(startSignIn).mockResolvedValue(signInView({ state: 'waiting', code: 'ABCD-1234' }));
    const { onSaved } = open({ ...cliFlow, kind: 'device-code' });
    await screen.findByText('ABCD-1234');
    act(() => receive('signIn', { id: 'claude', session: 'other', part: { changed: { state: 'done' }, removed: [] } }));
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('reads the session once after a reconnect', async () => {
    vi.mocked(startSignIn).mockResolvedValue(signInView({ state: 'waiting', code: 'ABCD-1234' }));
    vi.mocked(getSignIn).mockResolvedValue(signInView({ state: 'done' }));
    const { onSaved } = open({ ...cliFlow, kind: 'device-code' });
    await screen.findByText('ABCD-1234');
    act(() => receive('connect'));
    act(() => receive('disconnect'));
    act(() => receive('connect'));

    await vi.waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(getSignIn).toHaveBeenCalledTimes(1);
    expect(getSignIn).toHaveBeenCalledWith('claude', 'session-1');
  });

  it('one dialog per flow kind', async () => {
    vi.mocked(startSignIn).mockResolvedValue(signInView());
    open(secretFlow);
    expect(screen.getByRole('dialog', { name: 'Paste an API key' })).toBeInTheDocument();
  });

  it('a redirect flow is a link to its url', async () => {
    render(
      <RedirectFlow
        flow={{ kind: 'redirect', label: 'Connect GitHub', fields: [], helpUrl: null, url: '/auth/github/login' }}
        connected={false}
      />,
    );

    expect(screen.getByRole('link', { name: 'Connect GitHub' })).toHaveAttribute('href', '/auth/github/login');
  });

  it('Tab reaches Connect and Enter opens the dialog', async () => {
    render(<ConnectionCard card={connectionCard({ flows: [secretFlow] })} onChanged={() => undefined} />);
    await userEvent.setup({ delay: null }).tab();

    expect(screen.getByRole('button', { name: 'Connect' })).toHaveFocus();
    await userEvent.setup({ delay: null }).keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

const paperOf = (): Element => screen.getByRole('dialog').closest('.MuiDialog-paper')!;

describe('flow dialogs at 375 px', () => {
  mediaWidth(375);

  it('the fields flow is full screen with Save in its actions row', () => {
    open(formFlow);

    expect(paperOf()).toHaveClass('MuiDialog-paperFullScreen');
    expect(screen.getByRole('button', { name: 'Save' }).closest('.MuiDialogActions-root')).not.toBeNull();
  });

  it('the sign-in flow is full screen', () => {
    vi.mocked(startSignIn).mockResolvedValue(signInView({ state: 'code', link: 'https://claude.test/auth' }));
    open(cliFlow);

    expect(paperOf()).toHaveClass('MuiDialog-paperFullScreen');
  });
});

describe('flow dialogs at 1280 px', () => {
  mediaWidth(1280);

  it('neither flow is full screen', () => {
    vi.mocked(startSignIn).mockResolvedValue(signInView({ state: 'code', link: 'https://claude.test/auth' }));
    open(formFlow);
    expect(paperOf()).not.toHaveClass('MuiDialog-paperFullScreen');
    cleanup();
    open(cliFlow);
    expect(paperOf()).not.toHaveClass('MuiDialog-paperFullScreen');
  });
});
