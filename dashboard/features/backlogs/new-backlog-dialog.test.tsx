import { remoteEntryKey } from '@contract/views/live';
import { act, render as renderInto, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBacklog } from '../../lib/endpoints/backlog-endpoints';
import { createRepository, listProjects, listRemote, refreshRemote } from '../../lib/endpoints/endpoints';
import { itemsPart } from '../../test/fixtures/backlog-fixtures';
import { receive } from '../../test/environment/fake-socket';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../shell';
import { NewBacklogDialog } from './new-backlog-dialog';

vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ createBacklog: vi.fn() }));
vi.mock('../../lib/endpoints/endpoints', () => ({
  createRepository: vi.fn(),
  listProjects: vi.fn(),
  listRemote: vi.fn(),
  refreshRemote: vi.fn(),
}));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

const render = (ui: ReactElement) =>
  renderInto(ui, {
    wrapper: ({ children }) => (
      <QueryWrapper>
        <LiveBridgeProvider>{children}</LiveBridgeProvider>
      </QueryWrapper>
    ),
  });

let user: UserEvent;

beforeEach(() => {
  user = userEvent.setup({ delay: null });
  vi.mocked(listProjects).mockResolvedValue({ projects: ['shop', 'api'] });
  vi.mocked(listRemote).mockResolvedValue({
    repositories: [],
    owners: [],
    reason: null,
    allowedNames: [],
    loading: false,
    error: null,
  });
});

async function fill(): Promise<void> {
  await user.click(screen.getByRole('textbox', { name: 'Name' }));
  await user.paste('checkout');
  await user.click(await screen.findByRole('combobox', { name: 'Projects' }));
  await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'shop' }));
  await user.click(screen.getByRole('radio', { name: 'wait for my OK' }));
}

/** The host lets the person create `payments` in `acme`: set before the dialog reads the remote list. */
function allowCreatingPayments(): void {
  vi.mocked(listRemote).mockResolvedValue({
    repositories: [],
    owners: [{ host: 'github', login: 'acme', kind: 'organization' }],
    reason: null,
    allowedNames: [],
    loading: false,
    error: null,
  });
  vi.mocked(createRepository).mockImplementation(async () => {
    act(() =>
      receive('command', {
        commandId: 'c1',
        part: {
          view: {
            commandId: 'c1',
            type: 'create-repository',
            state: 'succeeded',
            error: null,
            value: {
              host: 'github',
              owner: 'acme',
              name: 'payments',
              visibility: 'private',
              defaultBranch: 'main',
              cloned: true,
            },
          },
        },
      }),
    );
    return { commandId: 'c1' };
  });
}

/** Creates `payments` through ProjectPicker with the dialog's New repository, so it is picked after `shop`. */
async function createPayments(): Promise<void> {
  await waitFor(() => expect(screen.getByRole('button', { name: 'New repository' })).toBeEnabled());
  await user.click(screen.getByRole('button', { name: 'New repository' }));
  await user.click(await screen.findByRole('textbox', { name: 'Name' }));
  await user.paste('payments');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('checkout'));
}

const readOnlyBoxOf = (repository: string) =>
  within(screen.getByRole('group', { name: repository })).getByRole('checkbox', { name: 'Read only' });

describe('NewBacklogDialog', () => {
  it('creates the backlog with its name, repositories, read-only names and merge mode, then opens it', async () => {
    vi.mocked(createBacklog).mockResolvedValue(itemsPart());
    render(<NewBacklogDialog open onClose={vi.fn()} />);

    await fill();
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(createBacklog).toHaveBeenCalledWith({
      name: 'checkout',
      repositories: ['shop'],
      readOnly: [],
      mergeMode: 'ok',
    });
    expect(window.location.pathname).toBe('/backlogs/checkout');
  });

  it('includes a repository created through ProjectPicker with the picked repositories', async () => {
    vi.mocked(createBacklog).mockResolvedValue(itemsPart());
    allowCreatingPayments();
    render(<NewBacklogDialog open onClose={vi.fn()} />);

    await fill();
    await createPayments();
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(createBacklog).toHaveBeenCalledWith({
        name: 'checkout',
        repositories: ['shop', 'payments'],
        readOnly: [],
        mergeMode: 'ok',
      }),
    );
    expect(window.location.pathname).toBe('/backlogs/checkout');
  });

  it('has one Read only box per picked repository, off at first, and sends only the ticked ones', async () => {
    vi.mocked(createBacklog).mockResolvedValue(itemsPart());
    allowCreatingPayments();
    render(<NewBacklogDialog open onClose={vi.fn()} />);

    await fill();
    await createPayments();
    expect(readOnlyBoxOf('shop')).not.toBeChecked();
    expect(readOnlyBoxOf('payments')).not.toBeChecked();

    await user.click(readOnlyBoxOf('payments'));
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(createBacklog).toHaveBeenCalledWith({
      name: 'checkout',
      repositories: ['shop', 'payments'],
      readOnly: ['payments'],
      mergeMode: 'ok',
    });
  });

  it('drops the tick of an unpicked repository, so picking it again shows an unticked box', async () => {
    allowCreatingPayments();
    render(<NewBacklogDialog open onClose={vi.fn()} />);

    await fill();
    await createPayments();
    await user.click(readOnlyBoxOf('payments'));

    screen.getByRole('combobox', { name: 'Projects' }).focus();
    await user.keyboard('{ArrowDown}');
    await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'payments' }));
    expect(screen.queryByRole('group', { name: 'payments' })).toBeNull();

    await user.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'payments' }));
    expect(readOnlyBoxOf('payments')).not.toBeChecked();
  });

  it('shows a failed remote list with its error and a Refresh that refreshes it', async () => {
    vi.mocked(listRemote).mockRejectedValue(new Error('GitHub is down'));
    vi.mocked(refreshRemote).mockResolvedValue({
      repositories: [],
      owners: [],
      reason: 'No token',
      allowedNames: [],
      loading: false,
      error: null,
    });
    render(<NewBacklogDialog open onClose={vi.fn()} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Repositories could not be loaded: GitHub is down');
    await user.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(refreshRemote).toHaveBeenCalledTimes(1);
  });

  it('refuses a repository that exists once the list is read again after a lost create answer', async () => {
    const owners = [{ host: 'github', login: 'acme', kind: 'organization' as const }];
    const list = { repositories: [], owners, reason: null, allowedNames: [], loading: false, error: null };
    vi.mocked(listRemote).mockResolvedValue(list);
    vi.mocked(createRepository).mockRejectedValue(new Error('The server is busy'));
    render(<NewBacklogDialog open onClose={vi.fn()} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'New repository' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'New repository' }));
    await user.click(await screen.findByRole('textbox', { name: 'Name' }));
    await user.paste('payments');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('The server is busy')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled();

    const created = {
      host: 'github',
      owner: 'acme',
      name: 'payments',
      visibility: 'private' as const,
      defaultBranch: 'main',
    };
    const entry = { ...created, cloned: true };
    act(() =>
      receive('remote', {
        part: { repositories: { changed: [entry], removed: [], order: [remoteEntryKey(entry)] } },
      }),
    );

    expect(await screen.findByText('payments already exists')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
  });

  it('shows the refusal of the server as an alert and stays', async () => {
    vi.mocked(createBacklog).mockRejectedValue(new Error('A backlog named checkout exists'));
    render(<NewBacklogDialog open onClose={vi.fn()} />);

    await fill();
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('A backlog named checkout exists');
    expect(window.location.pathname).toBe('/');
  });
});
