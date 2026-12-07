import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionsView } from '@contract/api';
import type { ConnectionCard } from '@contract/people/connections';
import {
  disconnect,
  disconnectIntegration,
  getConnections,
  getIntegrationCards,
  getOwner,
  getProviders,
  replaceApp,
  saveApplication,
  testIntegration,
} from '../../lib/endpoints/endpoints';
import { connectionCard } from '../../test/fixtures/fixtures';
import { mediaWidth } from '../../test/environment/viewport';
import { ConnectionsPage } from './page';

vi.mock('../../lib/endpoints/endpoints', () => ({
  getConnections: vi.fn(),
  disconnect: vi.fn(),
  replaceApp: vi.fn(),
  saveApplication: vi.fn(),
  getOwner: vi.fn(),
  getProviders: vi.fn(),
  getIntegrationCards: vi.fn(),
  disconnectIntegration: vi.fn(),
  saveIntegration: vi.fn(),
  testIntegration: vi.fn(),
  startSignIn: vi.fn(),
  getSignIn: vi.fn(),
  sendSignInCode: vi.fn(),
  installMore: vi.fn(),
  reconnectUrl: (host: string) => `/auth/${host}/login`,
}));

const connected: ConnectionsView = {
  connections: [
    {
      host: 'github',
      appLabel: 'App',
      installs: true,
      app: {
        name: 'swarmloop-app',
        clientId: 'Iv.fake',
        madeBy: 'alice',
        settingsUrl: 'https://github.com/settings/apps/swarmloop-app',
      },
      unreachable: [],
      mayReplace: true,
      account: 'alice',
      repositories: ['alice/site', 'acme/api'],
      selection: 'selected',
      health: { status: 'ok', expiresAt: '2026-11-08T21:50:00.000Z', refreshedAt: '2026-11-08T13:50:00.000Z' },
    },
    {
      host: 'gitlab',
      appLabel: 'Application',
      installs: false,
      app: null,
      mayReplace: false,
      account: null,
      repositories: [],
      selection: null,
      health: null,
    },
  ],
};

const redirect = { kind: 'redirect' as const, label: 'Connect', fields: [], helpUrl: null };
const cards: ConnectionCard[] = [
  connectionCard({
    id: 'github',
    logo: 'github',
    label: 'GitHub',
    flows: [{ ...redirect, url: '/auth/github/login' }],
  }),
  connectionCard({
    id: 'gitlab',
    logo: 'gitlab',
    label: 'GitLab',
    flows: [{ ...redirect, url: '/auth/gitlab/login' }],
  }),
  connectionCard(),
];

beforeEach(() => {
  vi.mocked(getIntegrationCards).mockReset().mockResolvedValue({ cards });
  vi.mocked(disconnectIntegration).mockReset();
  vi.mocked(testIntegration).mockReset();
  window.location.hash = '';
  vi.mocked(getConnections).mockReset();
  vi.mocked(disconnect).mockReset();
  vi.mocked(replaceApp).mockReset();
  vi.mocked(getOwner).mockReset().mockResolvedValue({ owner: 'acme', others: [] });
  vi.mocked(getProviders).mockReset().mockResolvedValue({ providers: [], tokens: [] });
});

describe('ConnectionsPage', () => {
  it('shows the account, the repositories and the health of the token', async () => {
    vi.mocked(getConnections).mockResolvedValue(connected);
    render(<ConnectionsPage />);

    const github = await screen.findByRole('region', { name: 'GitHub' });
    expect(github).toHaveTextContent('Signed in as alice');
    expect(github).toHaveTextContent('swarmloop-app');
    expect(github).toHaveTextContent('connected');
    expect(github).toHaveTextContent('Token expires');
    expect(github).toHaveTextContent('refreshed');
    expect(github).toHaveTextContent('2 repositories');
    expect(screen.queryByText('acme/api')).not.toBeInTheDocument();
    await userEvent.setup({ delay: null }).click(within(github).getByRole('button', { name: 'Show' }));
    expect(screen.getByText('acme/api')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install on more repositories' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reconnect' })).toHaveAttribute('href', '/auth/github/login');
    expect(screen.getByRole('region', { name: 'GitLab' })).toHaveTextContent('not connected');
  });

  it('asks once before Disconnect and then shows the host as cleared', async () => {
    vi.mocked(getConnections).mockResolvedValueOnce(connected);
    vi.mocked(disconnect).mockResolvedValue({ ok: true });
    render(<ConnectionsPage />);
    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: 'Disconnect' }));

    expect(disconnect).not.toHaveBeenCalled();
    vi.mocked(getConnections).mockResolvedValue({
      connections: connected.connections.map((item) => ({ ...item, account: null, repositories: [], health: null })),
    });
    await userEvent
      .setup({ delay: null })
      .click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disconnect' }));

    await waitFor(() => expect(disconnect).toHaveBeenCalledWith('github'));
    await waitFor(() => expect(screen.queryByText('Signed in as alice')).not.toBeInTheDocument());
    expect(screen.getAllByText('not connected')).toHaveLength(2);
  });

  const withReplace = (mayReplace: boolean, madeBy: string | null): ConnectionsView => ({
    connections: connected.connections.map((item) =>
      item.host === 'github' && item.app ? { ...item, mayReplace, app: { ...item.app, madeBy } } : item,
    ),
  });

  it('shows Replace app to an admin who did not make the app', async () => {
    vi.mocked(getConnections).mockResolvedValue(withReplace(true, 'alice'));
    render(<ConnectionsPage />);

    expect(await screen.findByRole('button', { name: 'Replace app' })).toBeEnabled();
    expect(screen.queryByText(/can replace this app/)).not.toBeInTheDocument();
  });

  it('tells a member who can replace the app', async () => {
    vi.mocked(getConnections).mockResolvedValue(withReplace(false, 'alice'));
    render(<ConnectionsPage />);

    expect(await screen.findByText('Only alice or an admin can replace this app')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Replace app' })).not.toBeInTheDocument();
  });

  it('says only an admin can replace an app with no maker, and names a legacy maker', async () => {
    vi.mocked(getConnections).mockResolvedValue(withReplace(false, null));
    const { unmount } = render(<ConnectionsPage />);
    expect(await screen.findByText('Only an admin can replace this app')).toBeInTheDocument();
    unmount();

    vi.mocked(getConnections).mockResolvedValue(withReplace(false, 'machine'));
    render(<ConnectionsPage />);
    expect(
      await screen.findByText('Only machine (before personal tokens) or an admin can replace this app'),
    ).toBeInTheDocument();
  });

  it('confirms with the app name and its GitHub settings, then shows the first-run form', async () => {
    const withPeople = (people: string[]): ConnectionsView => ({
      connections: connected.connections.map((item) =>
        item.host === 'github' ? { ...item, connected: people } : item,
      ),
    });
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => undefined);
    vi.mocked(getConnections).mockResolvedValue(withPeople(['alice', 'bob']));
    vi.mocked(replaceApp).mockResolvedValue({ action: 'https://github.com/settings/apps/new', manifest: { a: 1 } });
    const { unmount } = render(<ConnectionsPage />);
    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: 'Replace app' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Replace swarmloop-app?');
    expect(dialog).toHaveTextContent('alice, bob will be disconnected.');
    expect(dialog).toHaveTextContent('Their runs wait with GIT_AUTH until they log in again.');
    expect(dialog).toHaveTextContent('The app on GitHub stays');
    expect(within(dialog).getByRole('link', { name: 'GitHub settings' })).toHaveAttribute(
      'href',
      'https://github.com/settings/apps/swarmloop-app',
    );
    expect(replaceApp).not.toHaveBeenCalled();
    await userEvent.setup({ delay: null }).click(within(dialog).getByRole('button', { name: 'Replace app' }));

    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(document.querySelector('form')).toHaveAttribute('action', 'https://github.com/settings/apps/new');
    expect(document.querySelector('input[name="manifest"]')).toHaveValue('{"a":1}');
    unmount();

    vi.mocked(getConnections).mockResolvedValue(withPeople(['a', 'b', 'c', 'd', 'e', 'f']));
    render(<ConnectionsPage />);
    await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: 'Replace app' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('6 people will be disconnected.');
    submit.mockRestore();
  });

  it('warns about the owners the installation misses, and only then', async () => {
    const withMissing = {
      connections: connected.connections.map((item) =>
        item.host === 'github' ? { ...item, unreachable: ['acme/site', 'zed/api'] } : item,
      ),
    };
    vi.mocked(getConnections).mockResolvedValueOnce(withMissing);
    const { unmount } = render(<ConnectionsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('acme/site, zed/api');
    unmount();

    vi.mocked(getConnections).mockResolvedValue(connected);
    render(<ConnectionsPage />);
    await screen.findByRole('region', { name: 'GitHub' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows placeholders until the data arrives', async () => {
    vi.mocked(getConnections).mockResolvedValue(connected);
    render(<ConnectionsPage />);
    expect(screen.getAllByTestId('connections-placeholder').length).toBeGreaterThan(0);

    await screen.findByRole('region', { name: 'GitHub' });
    expect(screen.queryByTestId('connections-placeholder')).not.toBeInTheDocument();
  });

  it('folds 71 repositories behind Show and shows no client id', async () => {
    const many = Array.from({ length: 71 }, (_, index) => `acme/repo-${index}`);
    vi.mocked(getConnections).mockResolvedValue({
      connections: connected.connections.map((item) =>
        item.host === 'github' ? { ...item, repositories: many } : item,
      ),
    });
    render(<ConnectionsPage />);

    const github = await screen.findByRole('region', { name: 'GitHub' });
    expect(github).toHaveTextContent('71 repositories');
    expect(github).not.toHaveTextContent('Iv.fake');
    expect(screen.queryByText('acme/repo-0')).not.toBeInTheDocument();
    await userEvent.setup({ delay: null }).click(within(github).getByRole('button', { name: 'Show' }));
    expect(screen.getByText('acme/repo-70')).toBeInTheDocument();
  });

  it('offers the token form on a host that takes a token to a person with no account there', async () => {
    vi.mocked(getConnections).mockResolvedValue(connected);
    vi.mocked(getProviders).mockResolvedValue({
      providers: ['github'],
      tokens: [{ provider: 'gitlab', base: 'https://gitlab.test', tokenPage: 'https://gitlab.test/tokens' }],
    });
    render(<ConnectionsPage />);

    const gitlab = await screen.findByRole('region', { name: 'GitLab' });
    await within(gitlab).findByRole('link', { name: 'Create a token' });
    expect(within(gitlab).getByLabelText('Personal access token')).toBeInTheDocument();
    expect(within(gitlab).getByRole('button', { name: 'Sign in with token' })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'GitHub' })).queryByText('Create a token')).toBeNull();
  });

  it('keeps the old sentence on a host with no token entry', async () => {
    vi.mocked(getConnections).mockResolvedValue(connected);
    render(<ConnectionsPage />);

    expect(await screen.findByRole('region', { name: 'GitLab' })).toHaveTextContent(
      'No app or application is set up yet.',
    );
  });

  it('the Claude card draws from the card list and Disconnect clears it after the reload', async () => {
    vi.mocked(getConnections).mockResolvedValue(connected);
    vi.mocked(getIntegrationCards).mockResolvedValue({
      cards: cards.map((card) =>
        card.id === 'claude' ? connectionCard({ status: 'connected', account: 'alice@acme.test' }) : card,
      ),
    });
    vi.mocked(disconnectIntegration).mockResolvedValue({ ok: true });
    render(<ConnectionsPage />);
    const claude = await screen.findByRole('region', { name: 'Claude' });
    expect(claude).toHaveTextContent('Runs use your alice@acme.test');

    vi.mocked(getIntegrationCards).mockResolvedValue({ cards });
    const user = userEvent.setup({ delay: null });
    await user.click(within(claude).getByRole('button', { name: 'Disconnect' }));
    expect(disconnectIntegration).not.toHaveBeenCalled();
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disconnect' }));

    expect(disconnectIntegration).toHaveBeenCalledWith('claude');
    await waitFor(() => expect(screen.getByRole('region', { name: 'Claude' })).toHaveTextContent('Not connected'));
  });

  describe('the GitHub card', () => {
    const described = (serverDefault: boolean): ConnectionCard[] =>
      cards.map((card) =>
        card.id === 'github' ? { ...card, purpose: 'Pushes branches and opens merge requests', serverDefault } : card,
      );

    it('shows what it is for and the server default, and Test reaches the server for the signed-in account', async () => {
      vi.mocked(getConnections).mockResolvedValue(connected);
      vi.mocked(getIntegrationCards).mockResolvedValue({ cards: described(true) });
      vi.mocked(testIntegration).mockResolvedValue(connectionCard({ id: 'github', status: 'connected' }));
      render(<ConnectionsPage />);
      const github = await screen.findByRole('region', { name: 'GitHub' });

      expect(github).toHaveTextContent('Pushes branches and opens merge requests');
      expect(within(github).getByText('Server default')).toBeInTheDocument();
      expect(within(screen.getByRole('region', { name: 'GitLab' })).queryByText('Server default')).toBeNull();
      await userEvent.setup({ delay: null }).click(within(github).getByRole('button', { name: 'Test' }));

      expect(testIntegration).toHaveBeenCalledWith('github');
      expect(await within(github).findByText('Test passed')).toBeInTheDocument();
    });

    it('offers Test for the server default alone, with no Disconnect, and shows why a test fails', async () => {
      const signedOut: ConnectionsView = {
        connections: connected.connections.map((item) => ({ ...item, account: null, repositories: [], health: null })),
      };
      vi.mocked(getConnections).mockResolvedValue(signedOut);
      vi.mocked(getIntegrationCards).mockResolvedValue({ cards: described(true) });
      vi.mocked(testIntegration).mockResolvedValue(
        connectionCard({ id: 'github', status: 'attention', reason: 'GitHub answered 401' }),
      );
      render(<ConnectionsPage />);
      const github = await screen.findByRole('region', { name: 'GitHub' });

      expect(within(github).queryByRole('button', { name: 'Disconnect' })).toBeNull();
      await userEvent.setup({ delay: null }).click(within(github).getByRole('button', { name: 'Test' }));

      expect(await within(github).findByText('GitHub answered 401')).toBeInTheDocument();
    });

    it('has no Test when nothing is connected and the server has no default', async () => {
      const signedOut: ConnectionsView = {
        connections: connected.connections.map((item) => ({ ...item, account: null, repositories: [], health: null })),
      };
      vi.mocked(getConnections).mockResolvedValue(signedOut);
      vi.mocked(getIntegrationCards).mockResolvedValue({ cards: described(false) });
      render(<ConnectionsPage />);

      expect(
        within(await screen.findByRole('region', { name: 'GitHub' })).queryByRole('button', { name: 'Test' }),
      ).toBeNull();
    });
  });

  it('the hash #claude focuses the Claude card', async () => {
    vi.mocked(getConnections).mockResolvedValue(connected);
    window.location.hash = '#claude';
    render(<ConnectionsPage />);

    await waitFor(() => expect(screen.getByRole('region', { name: 'Claude' })).toHaveFocus());
  });

  it('GitHub and GitLab appear once', async () => {
    vi.mocked(getConnections).mockResolvedValue(connected);
    render(<ConnectionsPage />);
    await screen.findByRole('region', { name: 'Claude' });

    expect(screen.getAllByRole('region', { name: 'GitHub' })).toHaveLength(1);
    expect(screen.getAllByRole('region', { name: 'GitLab' })).toHaveLength(1);
  });
});

describe('ConnectionsPage at 375 px', () => {
  mediaWidth(375);

  it('gives each card the full row, with the fold and the token form inside the card', async () => {
    vi.mocked(getConnections).mockResolvedValue(connected);
    vi.mocked(getProviders).mockResolvedValue({
      providers: ['github'],
      tokens: [{ provider: 'gitlab', base: 'https://gitlab.test', tokenPage: 'https://gitlab.test/tokens' }],
    });
    render(<ConnectionsPage />);

    const github = await screen.findByRole('region', { name: 'GitHub' });
    const gitlab = screen.getByRole('region', { name: 'GitLab' });
    for (const card of [github, gitlab]) {
      expect(card.closest('.MuiGrid-root')).not.toHaveClass('MuiGrid-grid-md-6');
      expect(getComputedStyle(card.closest('.MuiGrid-root')!).width).toBe(
        'calc(100% * 12 / var(--Grid-parent-columns) - (var(--Grid-parent-columns) - 12) * (var(--Grid-parent-columnSpacing) / var(--Grid-parent-columns)))',
      );
    }
    expect(within(github).getByRole('button', { name: 'Show' })).toBeInTheDocument();
    expect(await within(gitlab).findByLabelText('Personal access token')).toBeInTheDocument();
  });

  it('completes the GitLab card of the first-run screen with the token and the application form', async () => {
    const gitlabSetup = {
      provider: 'gitlab',
      page: 'https://git.corp.example/-/user_settings/applications',
      callback: 'https://swarm.example/auth/gitlab/callback',
      scopes: ['read_user', 'api', 'write_repository'],
    };
    const gitlabToken = {
      provider: 'gitlab',
      base: 'https://git.corp.example',
      tokenPage: 'https://git.corp.example/t',
    };
    vi.mocked(getProviders).mockResolvedValue({ providers: [], tokens: [gitlabToken], applications: [gitlabSetup] });
    vi.mocked(getConnections).mockResolvedValue({
      connections: connected.connections.map((item) =>
        item.host === 'github' ? { ...item, app: null, account: null, mayReplace: false } : item,
      ),
    });
    render(<ConnectionsPage />);

    const card = await screen.findByRole('region', { name: 'Connect GitLab' });
    expect(within(card).getByLabelText('Personal access token')).toBeInTheDocument();
    expect(within(card).getByRole('form', { name: 'GitLab application' })).toBeInTheDocument();
  });

  describe('Replace application', () => {
    const setup = {
      provider: 'gitlab',
      page: 'https://git.corp.example/-/user_settings/applications',
      callback: 'https://swarm.example/auth/gitlab/callback',
      scopes: ['read_user', 'api', 'write_repository'],
    };
    const withGitlabApp: ConnectionsView = {
      connections: connected.connections.map((item) =>
        item.host === 'gitlab'
          ? {
              ...item,
              app: { name: 'OAuth application', clientId: 'gl-id', madeBy: 'alice', settingsUrl: null },
              mayReplace: true,
              connected: ['alice'],
            }
          : item,
      ),
    };

    beforeEach(() => {
      vi.mocked(getConnections).mockResolvedValue(withGitlabApp);
      vi.mocked(getProviders).mockResolvedValue({ providers: [], tokens: [], applications: [setup] });
    });

    it('opens the form in place of the card, and Cancel brings the card back', async () => {
      render(<ConnectionsPage />);
      const user = userEvent.setup({ delay: null });
      await user.click(await screen.findByRole('button', { name: 'Replace application' }));

      expect(screen.getByRole('form', { name: 'GitLab application' })).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'GitLab' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(await screen.findByRole('region', { name: 'GitLab' })).toBeInTheDocument();
    });

    it('closes the form and reads the page again after a save', async () => {
      vi.mocked(saveApplication).mockResolvedValue({ ok: true });
      render(<ConnectionsPage />);
      const user = userEvent.setup({ delay: null });
      await user.click(await screen.findByRole('button', { name: 'Replace application' }));
      await user.type(screen.getByLabelText(/Application ID/), 'new-id');
      await user.type(screen.getByLabelText(/Secret/), 'new-secret');
      await user.click(screen.getByRole('button', { name: 'Replace application' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Replace application' }));

      await waitFor(() => expect(saveApplication).toHaveBeenCalledWith('gitlab', 'new-id', 'new-secret'));
      expect(await screen.findByRole('region', { name: 'GitLab' })).toBeInTheDocument();
      expect(getConnections).toHaveBeenCalledTimes(2);
    });
  });

  it('shows the placeholders in one column', () => {
    vi.mocked(getConnections).mockReturnValue(new Promise(() => undefined));
    render(<ConnectionsPage />);

    const grid = screen.getAllByTestId('connections-placeholder')[0].parentElement!;
    expect(getComputedStyle(grid).gridTemplateColumns).toBe('minmax(0, 1fr)');
  });
});

describe('ConnectionsPage at 1280 px', () => {
  mediaWidth(1280);

  it('keeps two cards to a row from 900 px', async () => {
    vi.mocked(getConnections).mockResolvedValue(connected);
    render(<ConnectionsPage />);

    const github = await screen.findByRole('region', { name: 'GitHub' });
    expect(github.closest('.MuiGrid-root')).toHaveClass('MuiGrid-grid-md-6');
  });
});
