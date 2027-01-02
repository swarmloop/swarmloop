import { render as renderInto, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { RemoteEntry, RemoteListView } from '@contract/api';
import { LiveBridgeProvider } from '../../shell';
import { ProjectPicker } from './project-picker';

vi.mock('../../../lib/endpoints/endpoints', () => ({ createRepository: vi.fn(), getCommand: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

function Wrapper({ children }: { children: ReactNode }) {
  return <LiveBridgeProvider>{children}</LiveBridgeProvider>;
}

const render = (ui: ReactElement) => renderInto(ui, { wrapper: Wrapper });

const entry = (owner: string, name: string, extra: Partial<RemoteEntry> = {}): RemoteEntry => ({
  host: 'github',
  owner,
  name,
  visibility: 'private',
  defaultBranch: 'main',
  cloned: false,
  ...extra,
});

const view = (repositories: RemoteEntry[], extra: Partial<RemoteListView> = {}): RemoteListView => ({
  repositories,
  owners: [{ host: 'github', login: 'acme', kind: 'organization' }],
  reason: null,
  allowedNames: [],
  loading: false,
  error: null,
  ...extra,
});

describe('ProjectPicker', () => {
  it('shows frozen projects as chips with no way to remove them', () => {
    render(
      <ProjectPicker
        frozenProjects
        projectOptions={['swarmloop', 'docs']}
        pickedProjects={['swarmloop']}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByText('swarmloop')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete|remove|clear/i })).not.toBeInTheDocument();
  });

  it('reports the chosen projects through onChange', async () => {
    const user = userEvent.setup({ delay: null });
    const onChange = vi.fn();
    render(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={['swarmloop', 'docs']}
        pickedProjects={['swarmloop']}
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Projects' }));
    await user.click(await screen.findByRole('option', { name: 'docs' }));

    expect(onChange).toHaveBeenCalledWith(['swarmloop', 'docs']);
  });
  it('lists local folders first and then the repositories that are not cloned, tagged', async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={['swarmloop']}
        pickedProjects={[]}
        onChange={vi.fn()}
        remote={view([entry('acme', 'billing'), entry('acme', 'swarmloop', { cloned: true })])}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Projects' }));
    const options = await screen.findAllByRole('option');

    expect(options.map((option) => option.textContent)).toEqual(['swarmloop', 'privateacme/billingnot cloned']);
  });

  it('searches the owner and name of remote entries and picks one by its owner and name', async () => {
    const user = userEvent.setup({ delay: null });
    const onChange = vi.fn();
    render(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={['swarmloop', 'docs']}
        pickedProjects={['docs']}
        onChange={onChange}
        remote={view([entry('acme', 'billing'), entry('other', 'tool')])}
      />,
    );

    await user.type(screen.getByRole('combobox', { name: 'Projects' }), 'acme/bil');
    expect(screen.queryByRole('option', { name: /tool/ })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('option', { name: /acme\/billing/ }));

    expect(onChange).toHaveBeenCalledWith(['docs', 'acme/billing']);
  });

  it('offers a fork whose upstream is a local folder, and picks it by owner and name', async () => {
    const user = userEvent.setup({ delay: null });
    const onChange = vi.fn();
    render(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={['app']}
        pickedProjects={[]}
        onChange={onChange}
        remote={view([entry('alice', 'app')])}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Projects' }));
    await user.click(await screen.findByRole('option', { name: /alice\/app/ }));

    expect(onChange).toHaveBeenCalledWith(['alice/app']);
  });

  it('keeps the typed text and the filtered options when the parent draws again', async () => {
    const user = userEvent.setup({ delay: null });
    const draw = (remote: RemoteListView) => (
      <ProjectPicker
        frozenProjects={false}
        projectOptions={['swarmloop']}
        pickedProjects={['swarmloop']}
        onChange={vi.fn()}
        remote={remote}
      />
    );
    const { rerender } = render(draw(view([entry('acme', 'billing')])));
    const field = screen.getByRole('combobox', { name: 'Projects' });

    await user.type(field, 'acme/');
    rerender(draw(view([entry('acme', 'billing')])));
    expect(field).toHaveValue('acme/');

    rerender(draw(view([entry('acme', 'billing'), entry('acme', 'ledger'), entry('other', 'tool')])));
    expect(field).toHaveValue('acme/');
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'privateacme/billingnot cloned',
      'privateacme/ledgernot cloned',
    ]);
  });

  it('clears the typed text after a pick, with the list still open', async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={['swarmloop', 'docs']}
        pickedProjects={[]}
        onChange={vi.fn()}
      />,
    );
    const field = screen.getByRole('combobox', { name: 'Projects' });

    await user.type(field, 'doc');
    await user.click(await screen.findByRole('option', { name: 'docs' }));

    expect(field).toHaveValue('');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('clears the typed text when a picked project is removed', async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={['swarmloop', 'docs']}
        pickedProjects={['swarmloop']}
        onChange={vi.fn()}
      />,
    );
    const field = screen.getByRole('combobox', { name: 'Projects' });

    await user.type(field, 'doc');
    await user.click(screen.getByTestId('CancelIcon'));

    expect(field).toHaveValue('');
  });

  it('clears the typed text when the field is left', async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={['swarmloop', 'docs']}
        pickedProjects={[]}
        onChange={vi.fn()}
      />,
    );
    const field = screen.getByRole('combobox', { name: 'Projects' });

    await user.type(field, 'doc');
    await user.tab();

    expect(field).toHaveValue('');
  });

  it('disables a blocked entry and shows why', async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={[]}
        pickedProjects={[]}
        onChange={vi.fn()}
        remote={view([entry('acme', 'billing', { blocked: 'billing already exists as a folder for another remote' })])}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Projects' }));

    expect(await screen.findByRole('option', { name: /acme\/billing/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('billing already exists as a folder for another remote')).toBeInTheDocument();
  });

  it('says why there is nothing remote, and disables New repository with that reason', async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={[]}
        pickedProjects={[]}
        onChange={vi.fn()}
        remote={view([], { owners: [], reason: 'GITHUB_TOKEN or GITLAB_TOKEN is missing' })}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: 'Projects' }));

    expect(await screen.findByText('GITHUB_TOKEN or GITLAB_TOKEN is missing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New repository' })).toBeDisabled();
  });

  it('says it is loading while the server reads the list', () => {
    render(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={[]}
        pickedProjects={[]}
        onChange={vi.fn()}
        remote={view([], { loading: true })}
      />,
    );

    expect(screen.getByText('Loading repositories…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
  });

  it('shows a failed read with a Refresh, from the read or from the list', async () => {
    const user = userEvent.setup({ delay: null });
    const onRefresh = vi.fn();
    const { rerender } = renderInto(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={[]}
        pickedProjects={[]}
        onChange={vi.fn()}
        remote={view([])}
        remoteError="GitHub is down"
        onRefresh={onRefresh}
      />,
      { wrapper: Wrapper },
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Repositories could not be loaded: GitHub is down');
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    rerender(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={[]}
        pickedProjects={[]}
        onChange={vi.fn()}
        remote={view([], { error: 'gitlab: timed out' })}
        onRefresh={onRefresh}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Repositories could not be loaded: gitlab: timed out');
  });

  it('shows a Refresh button beside a listed list', () => {
    renderInto(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={[]}
        pickedProjects={[]}
        onChange={vi.fn()}
        remote={view([
          { host: 'github', owner: 'acme', name: 'app', visibility: 'public', defaultBranch: 'main', cloned: false },
        ])}
      />,
      { wrapper: Wrapper },
    );

    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
  });

  it('tells an empty list to be refreshed from the code host', () => {
    renderInto(
      <ProjectPicker
        frozenProjects={false}
        projectOptions={[]}
        pickedProjects={[]}
        onChange={vi.fn()}
        remote={view([])}
      />,
      { wrapper: Wrapper },
    );

    expect(screen.getByText(/No repositories are listed yet.*Refresh/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
  });
});
