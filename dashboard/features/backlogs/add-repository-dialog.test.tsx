import { act, render as renderInto, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addBacklogRepository } from '../../lib/endpoints/backlog-endpoints';
import { createRepository, listProjects, listRemote } from '../../lib/endpoints/endpoints';
import { backlogView, itemsPart } from '../../test/fixtures/backlog-fixtures';
import { receive } from '../../test/environment/fake-socket';
import { LiveBridgeProvider } from '../shell';
import { AddRepositoryDialog } from './add-repository-dialog';

vi.mock('../../lib/endpoints/backlog-endpoints', () => ({ addBacklogRepository: vi.fn() }));
vi.mock('../../lib/endpoints/endpoints', () => ({
  createRepository: vi.fn(),
  getCommand: vi.fn(),
  listProjects: vi.fn(),
  listRemote: vi.fn(),
  refreshRemote: vi.fn(),
}));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

const render = (ui: ReactElement) => renderInto(ui, { wrapper: LiveBridgeProvider });

const view = backlogView({ repositories: ['shop'] });

let user: UserEvent;

beforeEach(() => {
  user = userEvent.setup({ delay: null });
  vi.mocked(listProjects).mockResolvedValue({ projects: ['shop', 'api'] });
  vi.mocked(listRemote).mockResolvedValue({
    repositories: [
      { host: 'github', owner: 'acme', name: 'app', visibility: 'private', defaultBranch: 'main', cloned: false },
    ],
    owners: [],
    reason: null,
    allowedNames: [],
    loading: false,
    error: null,
  });
});

async function openOptions(): Promise<HTMLElement> {
  await user.click(await screen.findByRole('combobox', { name: 'Projects' }));
  return screen.findByRole('listbox');
}

async function pickOption(name: RegExp | string): Promise<void> {
  await openOptions();
  await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name }));
}

const readOnlyBox = () => screen.getByRole('checkbox', { name: 'Read only' });
const addButton = () => screen.getByRole('button', { name: 'Add' });

describe('AddRepositoryDialog', () => {
  it('offers the folders not in scope and the repositories not cloned yet, and picks by owner and name', async () => {
    render(<AddRepositoryDialog open view={view} onClose={vi.fn()} onItems={vi.fn()} />);

    const options = within(await openOptions()).getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent('api');
    expect(options[1]).toHaveTextContent('acme/app');
    await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: /acme\/app/ }));

    expect(addBacklogRepository).not.toHaveBeenCalled();
    expect(addButton()).toBeEnabled();
  });

  it('has the box off and Add disabled at first', async () => {
    render(<AddRepositoryDialog open view={view} onClose={vi.fn()} onItems={vi.fn()} />);

    expect(readOnlyBox()).not.toBeChecked();
    expect(addButton()).toBeDisabled();
  });

  it('adds the pick at Add, with the box off, then closes', async () => {
    const answer = itemsPart({
      own: { repositories: ['shop', 'app'], readOnly: [], mergeMode: 'green', paused: false },
    });
    vi.mocked(addBacklogRepository).mockResolvedValue(answer);
    const onItems = vi.fn();
    const onClose = vi.fn();
    render(<AddRepositoryDialog open view={view} onClose={onClose} onItems={onItems} />);

    await pickOption(/acme\/app/);
    await user.click(addButton());

    expect(addBacklogRepository).toHaveBeenCalledWith(view.name, { repository: 'acme/app', readOnly: false });
    expect(onItems).toHaveBeenCalledWith(answer);
    expect(onClose).toHaveBeenCalled();
  });

  it('adds the pick stored read only when the box is ticked', async () => {
    vi.mocked(addBacklogRepository).mockResolvedValue(itemsPart());
    render(<AddRepositoryDialog open view={view} onClose={vi.fn()} onItems={vi.fn()} />);

    await pickOption(/acme\/app/);
    await user.click(readOnlyBox());
    await user.click(addButton());

    expect(addBacklogRepository).toHaveBeenCalledWith(view.name, { repository: 'acme/app', readOnly: true });
  });

  it('makes a repository created through ProjectPicker the pick', async () => {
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
    vi.mocked(addBacklogRepository).mockResolvedValue(itemsPart());
    render(<AddRepositoryDialog open view={view} onClose={vi.fn()} onItems={vi.fn()} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'New repository' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'New repository' }));
    await user.click(await screen.findByRole('textbox', { name: 'Name' }));
    await user.paste('payments');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(addButton()).toBeEnabled());
    await user.click(addButton());

    expect(addBacklogRepository).toHaveBeenCalledWith(view.name, { repository: 'payments', readOnly: false });
  });

  it('clears the pick and the box on close, so a reopened dialog starts over', async () => {
    const ui = (open: boolean) => <AddRepositoryDialog open={open} view={view} onClose={vi.fn()} onItems={vi.fn()} />;
    const { rerender } = render(ui(true));

    await pickOption(/acme\/app/);
    await user.click(readOnlyBox());
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    rerender(ui(false));
    rerender(ui(true));

    expect(readOnlyBox()).not.toBeChecked();
    expect(addButton()).toBeDisabled();
    expect(addBacklogRepository).not.toHaveBeenCalled();
  });

  it('shows the refusal of the server as an alert and stays open', async () => {
    vi.mocked(addBacklogRepository).mockRejectedValue(new Error('acme/app cannot be cloned: no access'));
    const onClose = vi.fn();
    render(<AddRepositoryDialog open view={view} onClose={onClose} onItems={vi.fn()} />);

    await pickOption(/acme\/app/);
    await user.click(addButton());

    expect(await screen.findByRole('alert')).toHaveTextContent('acme/app cannot be cloned: no access');
    expect(onClose).not.toHaveBeenCalled();
  });
});
