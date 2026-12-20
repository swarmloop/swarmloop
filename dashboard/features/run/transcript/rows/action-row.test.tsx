import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { commandEvents, stepEvent } from '../../../../test/fixtures/step-events';
import type { ActionRow, FoldedRow, NoteRow } from '../model/action-rows';
import { ActionRowView } from './action-row';
import { NoteLine } from './note-line';

type Started = Extract<ActionRow['opens'], { type: 'command' }>['event'];
type Finished = NonNullable<Extract<ActionRow['opens'], { type: 'command' }>['end']>;

const base = { row: 'action', key: 'k', at: '2026-01-01T00:00:00.000Z', state: 'ok', change: null } as const;

function commandRow(output: string | null, omittedLines = 0): ActionRow {
  const [started, finished] = commandEvents(1, 's', { executable: 'make', args: ['test'], output, omittedLines });
  return {
    ...base,
    action: 'run',
    line: 'make test',
    durationMs: 73_000,
    opens: { type: 'command', event: started as Started, end: finished as Finished },
  };
}

const toolRow = (target: string, resultLine = ''): ActionRow => ({
  ...base,
  action: 'read',
  line: target,
  durationMs: 1000,
  opens: {
    type: 'tool',
    event: stepEvent(2, {
      kind: 'agent.tool',
      tool: 'Read',
      target,
      status: 'ok',
      durationMs: 1000,
      resultLine,
    }) as never,
  },
});

const show = (row: ActionRow | FoldedRow, now = 0) => render(<ActionRowView row={row} now={now} />);

describe('ActionRowView', () => {
  it('shows the kind, the command on one line, its time and its result mark', () => {
    show(commandRow(null));

    const row = screen.getByRole('button', { name: /make test/ });
    expect(row).toHaveTextContent('Run');
    expect(row).toHaveTextContent('1m 13s');
    expect(within(row).getByRole('img', { name: 'went well' })).toBeInTheDocument();
    expect(row).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens the whole command, its output and its exit, and closes again', async () => {
    const user = userEvent.setup({ delay: null });
    show(commandRow('all green'));

    await user.click(screen.getByRole('button', { name: /make test/ }));
    expect(screen.getByText('$ make test')).toBeInTheDocument();
    expect(screen.getByText('all green')).toBeInTheDocument();
    expect(screen.getByText('exit 0 · 2s')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /make test/ }));
    expect(screen.queryByText('all green')).not.toBeInTheDocument();
  });

  it('says how much of a shortened output is left out and where the whole is', async () => {
    const user = userEvent.setup({ delay: null });
    const output = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join('\n');
    show(commandRow(output, 500));

    await user.click(screen.getByRole('button', { name: /make test/ }));
    expect(screen.getByText(/^… 560 earlier lines not shown/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show whole output' }));
    expect(
      screen.getByText(/^… 500 earlier lines not shown; the whole output is in the step's log/),
    ).toBeInTheDocument();
  });

  it('opens a read with its target and result, and says the whole is in the step log', async () => {
    const user = userEvent.setup({ delay: null });
    show(toolRow('src/a.ts', 'read 40 lines'));

    await user.click(screen.getByRole('button', { name: /src\/a\.ts/ }));
    expect(screen.getByText('read 40 lines')).toBeInTheDocument();
    expect(screen.getByText("The whole output is in the step's log.")).toBeInTheDocument();
  });

  it('shows the lines an edit added and removed after its file', () => {
    show({ ...toolRow('src/a.ts'), action: 'edit', change: { added: 6, removed: 2 } });

    const row = screen.getByRole('button', { name: /src\/a\.ts/ });
    expect(row).toHaveTextContent('Edit');
    expect(within(row).getByText('+6')).toBeInTheDocument();
    expect(within(row).getByText('−2')).toBeInTheDocument();
  });

  it('keeps the words of an HTTP call and opens its method, URL, status and time', async () => {
    const user = userEvent.setup({ delay: null });
    const event = stepEvent(3, {
      kind: 'http.call',
      method: 'GET',
      url: 'https://jira.example/rest/api/2/issue/PROJ-30',
      statusCode: 200,
      durationMs: 340,
    });
    show({
      ...base,
      action: 'call',
      line: 'Jira: read PROJ-30',
      durationMs: 340,
      opens: { type: 'call', event: event as never },
    });

    await user.click(screen.getByRole('button', { name: /Jira: read PROJ-30/ }));
    expect(screen.getByText('GET https://jira.example/rest/api/2/issue/PROJ-30 → 200 · 0s')).toBeInTheDocument();
  });

  it('shows how long a running action has run from the time now', () => {
    show({ ...commandRow(null), durationMs: null, state: 'running' }, Date.parse('2026-01-01T00:00:42.000Z'));

    const row = screen.getByRole('button', { name: /make test/ });
    expect(row).toHaveTextContent('42s');
    expect(within(row).getByRole('img', { name: 'running' })).toBeInTheDocument();
  });

  it('opens a folded line into the reads it holds', async () => {
    const user = userEvent.setup({ delay: null });
    const rows = [toolRow('a.ts'), toolRow('b.ts')].map((row, index) => ({ ...row, key: `r${index}` }));
    show({
      row: 'fold',
      key: 'f',
      line: 'Read 2 files: a.ts, b.ts',
      at: base.at,
      durationMs: 2000,
      reads: 2,
      searches: 0,
      rows,
    });

    const fold = screen.getByRole('button', { name: /Read 2 files: a\.ts, b\.ts/ });
    expect(fold).toHaveTextContent('2s');
    await user.click(fold);
    expect(screen.getByRole('button', { name: /^Read a\.ts/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Read b\.ts/ })).toBeInTheDocument();
  });
});

describe('NoteLine', () => {
  const note = (shortened: boolean): NoteRow => ({ row: 'note', key: 'n', at: '', text: 'Looking around', shortened });

  it('is a plain line with no button', () => {
    render(<NoteLine note={note(false)} />);

    expect(screen.getByText('Looking around')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('links a shortened message to the full exchange', () => {
    render(<NoteLine note={note(true)} />);

    expect(screen.getByRole('link', { name: 'full exchange' })).toHaveAttribute('href', '#exchanges');
  });
});
