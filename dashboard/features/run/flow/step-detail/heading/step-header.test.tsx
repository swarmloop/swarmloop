import { render, screen } from '@testing-library/react';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { theme } from '../../../../../lib/appearance/theme';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { stepView, visitView } from '../../../../../test/fixtures/fixtures';
import { StepHeader } from './step-header';

function header(overrides: Partial<ComponentProps<typeof StepHeader>> = {}, themed = false) {
  const view = stepView({ visits: [visitView({ id: 1, attempt: 1 }), visitView({ id: 2, attempt: 2 })] });
  const props = {
    step: 'implement',
    view,
    attempt: 1,
    runKey: 'run-1',
    attempts: 2,
    visit: view.visits[1],
    label: 'done',
    shownDuration: 1000,
    shownAttempt: 2,
    ...overrides,
  };
  const body = <StepHeader {...props} />;
  render(themed ? <ThemeProvider theme={theme}>{body}</ThemeProvider> : body);
  return props;
}

describe('StepHeader', () => {
  it('shows the step label', () => {
    header();

    expect(screen.getByText('implement')).toBeInTheDocument();
  });

  it('shows a visit that waited as a chip with no icon and an outlined Replay', () => {
    header({ label: 'waited', waited: true, onReplay: vi.fn() }, true);

    const chip = screen.getByText('waited').closest('.MuiChip-root')!;
    expect(chip.querySelector('.MuiChip-icon')).toBeNull();
    expect(screen.getByRole('button', { name: 'Replay' })).toHaveClass('MuiButton-outlined');
    expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
  });

  it('keeps Run again on one line and lets the attempts scroll in the room that is left', () => {
    header({ onReplay: vi.fn() }, true);

    const button = screen.getByRole('button', { name: 'Run again' });
    expect(button).toHaveStyle({ whiteSpace: 'nowrap' });
    expect(button.parentElement).toHaveStyle({ flexShrink: '0' });
    const scroller = screen.getByRole('button', { name: '2' }).parentElement!;
    expect(scroller).toHaveStyle({ overflowX: 'auto' });
    expect(scroller.parentElement).toHaveStyle({ flex: '1 1 auto' });
  });

  it('shows a checks step with the time in line, the time they ran and the counts: no cost, tokens, cpu or model line', () => {
    const view = stepView({
      descriptor: { name: 'checks', kind: 'server' },
      visits: [visitView({ usd: 1.5, tokensIn: 9, tokensOut: 8, cpuPeak: 70, preparedMs: 10_260_000 })],
    });
    header({
      view,
      visit: view.visits[0],
      attempt: 0,
      attempts: 1,
      commands: { passed: 6, total: 6, skipped: 6, waitsForSlot: false, ranMs: 144_000 },
    });

    expect(screen.getByText('in line').parentElement).toHaveTextContent('in line2h 51m');
    expect(screen.getByText('ran').parentElement).toHaveTextContent('ran2m 24s');
    expect(screen.getByText('passed').parentElement).toHaveTextContent('passed6');
    expect(screen.getByText('skipped').parentElement).toHaveTextContent('skipped6');
    expect(screen.queryByText(/slowest/)).toBeNull();
    expect(screen.queryByText('time')).toBeNull();
    expect(screen.queryByText(/prepared in/)).toBeNull();
    expect(screen.queryByText(/\$/)).toBeNull();
    expect(screen.queryByText(/ in$| out$/)).toBeNull();
    expect(screen.queryByText(/cpu|mem /)).toBeNull();
    expect(screen.queryByText('server')).toBeNull();
  });

  it('leaves out the skipped count when no command was skipped and the time they ran before one started', () => {
    header({
      label: 'running',
      commands: { passed: 0, total: 8, skipped: 0, waitsForSlot: true, ranMs: null },
    });

    expect(screen.queryByText('skipped')).toBeNull();
    expect(screen.queryByText('ran')).toBeNull();
    expect(screen.getByText('passed').parentElement).toHaveTextContent('passed0');
  });

  it('shows the slowest server command of a long wait beside it, and nothing when the visit carries none', () => {
    const view = stepView({
      visits: [visitView({ preparedMs: 338_000, slowestPrepared: { command: 'git add -A', ms: 330_000 } })],
    });
    header({ view, visit: view.visits[0], attempt: 0, attempts: 1 });

    expect(screen.getByText('prepared in 5m 38s')).toBeInTheDocument();
    expect(screen.getByText('slowest before the attempt: git add -A 5m 30s')).toBeInTheDocument();
  });

  it('reads waits for a free check slot in place of running, and running when a command runs', () => {
    header({ label: 'running', commands: { passed: 0, total: 8, skipped: 4, waitsForSlot: true, ranMs: null } });

    expect(screen.getByText('waits for a free check slot')).toBeInTheDocument();
    expect(screen.queryByText('running')).toBeNull();
  });

  it('keeps running when a command runs', () => {
    header({ label: 'running', commands: { passed: 0, total: 8, skipped: 0, waitsForSlot: false, ranMs: null } });

    expect(screen.getByText('running')).toBeInTheDocument();
  });

  it('says the step has not run when there is no visit', () => {
    header({ view: stepView({ visits: [] }), visit: undefined, attempt: 0, attempts: 0 });

    expect(screen.getByText('This step has not run.')).toBeInTheDocument();
  });

  it('shows how long the run waited before a visit over 30 seconds', () => {
    const view = stepView({ visits: [visitView({ preparedMs: 338_000 })] });
    header({ view, visit: view.visits[0], attempt: 0, attempts: 1 });

    expect(screen.getByText('prepared in 5m 38s')).toBeInTheDocument();
  });

  it('shows no wait for a visit that waited 30 seconds or less', () => {
    const view = stepView({ visits: [visitView({ preparedMs: 10_000 })] });
    header({ view, visit: view.visits[0], attempt: 0, attempts: 1 });

    expect(screen.queryByText(/prepared in/)).toBeNull();
  });

  it('says the step is preparing, not that it has not run, while the run works on it', () => {
    header({ view: stepView({ visits: [] }), visit: undefined, attempt: 0, attempts: 0, preparing: true });

    expect(screen.queryByText('This step has not run.')).toBeNull();
    expect(screen.getByText('preparing')).toBeInTheDocument();
  });

  it('writes the picked attempt to the path, and none for the latest', async () => {
    const user = userEvent.setup({ delay: null });
    header();

    await user.click(screen.getByRole('button', { name: '1' }));
    expect(window.location.pathname).toBe('/runs/run-1/implement/1');

    await user.click(screen.getByRole('button', { name: '2' }));
    expect(window.location.pathname).toBe('/runs/run-1/implement');
  });

  it('labels the resume button with the label it is given', () => {
    header({ onResume: vi.fn(), resumeLabel: 'Re-run CI' });

    expect(screen.getByRole('button', { name: 'Re-run CI' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('keeps a lone Run again contained', () => {
    header({ onReplay: vi.fn() });

    expect(screen.getByRole('button', { name: 'Run again' })).toHaveClass('MuiButton-contained');
  });

  it('shows the peak memory of a server step when it was measured', () => {
    const view = stepView({
      descriptor: { name: 'checks', kind: 'server' },
      visits: [visitView({ memPeak: 3 * 1024 * 1024 })],
    });
    header({ view, visit: view.visits[0], attempt: 0, attempts: 1 });

    expect(screen.getByText('3 MB')).toBeInTheDocument();
  });

  it('calls onReplay and onResume from their buttons', async () => {
    const user = userEvent.setup({ delay: null });
    const props = header({ onReplay: vi.fn(), onResume: vi.fn() });

    await user.click(screen.getByRole('button', { name: 'Run again' }));
    await user.click(screen.getByRole('button', { name: 'Resume' }));

    expect(props.onReplay).toHaveBeenCalledTimes(1);
    expect(props.onResume).toHaveBeenCalledWith(expect.objectContaining({ type: 'click' }));
  });

  it('shows the kind, model and mode of an agent step', () => {
    const view = stepView({
      descriptor: {
        name: 'implement',
        kind: 'agent',
        agent: { runtime: 'claude', model: 'opus', mode: 'agent', tools: 'write', timeLimitMs: 1, session: 'fresh' },
      },
      visits: [visitView({ model: null })],
    });
    header({ view, visit: view.visits[0], attempt: 0, attempts: 1 });

    expect(screen.getByText('model')).toBeInTheDocument();
    expect(screen.getByText('opus')).toHaveStyle({ fontFamily: 'var(--font-mono)' });
    expect(screen.queryByText(/agent/)).not.toBeInTheDocument();
  });

  const claude = {
    name: 'implement',
    kind: 'agent' as const,
    agent: {
      runtime: 'claude',
      model: 'claude-opus-5-5',
      mode: 'agent' as const,
      tools: 'write' as const,
      timeLimitMs: 1,
      session: 'fresh' as const,
    },
  };

  describe('model', () => {
    it('shows the model the visit ran on before the descriptor model', () => {
      const view = stepView({ descriptor: claude, visits: [visitView({ model: 'claude-haiku-5-5' })] });
      header({ view, visit: view.visits[0], attempt: 0, attempts: 1 });

      expect(screen.getByText('claude-haiku-5-5')).toBeInTheDocument();
      expect(screen.queryByText('claude-opus-5-5')).toBeNull();
    });

    it('shows the descriptor model while the visit runs and has no model yet', () => {
      const view = stepView({ descriptor: claude, visits: [visitView({ model: null })] });
      header({ view, visit: view.visits[0], attempt: 0, attempts: 1 });

      expect(screen.getByText('claude-opus-5-5')).toBeInTheDocument();
    });
  });

  describe('effort', () => {
    const shown = (fields: Parameters<typeof visitView>[0]) => {
      const view = stepView({ descriptor: claude, visits: [visitView(fields)] });
      header({ view, visit: view.visits[0], attempt: 0, attempts: 1 });
    };

    it('shows the effort after the model', () => {
      shown({ effort: 'high' });

      expect(screen.getByText('effort')).toBeInTheDocument();
      expect(screen.getByText('high')).toBeInTheDocument();
    });

    it('marks an effort the epic raised', () => {
      shown({ effort: 'xhigh', effortNote: 'epic' });

      expect(screen.getByText('xhigh (epic)')).toBeInTheDocument();
    });

    it('adds nothing for a capped note', () => {
      shown({ effort: 'max', effortNote: 'capped:max' });

      expect(screen.getByText('max')).toBeInTheDocument();
      expect(screen.queryByText(/capped/)).not.toBeInTheDocument();
    });
  });

  it('shows the reviewers of code-review', () => {
    header({
      view: stepView({
        descriptor: {
          name: 'code-review',
          kind: 'agent',
          reviewers: [
            { name: 'quality', model: 'opus', mode: 'agent' },
            { name: 'security', model: 'opus', mode: 'agent' },
          ],
        },
      }),
    });

    expect(screen.getByText('reviewers: quality, security')).toBeInTheDocument();
  });

  it('says server for a server step and names no mode next to the kind', () => {
    header({ view: stepView({ descriptor: { name: 'commit', kind: 'server' } }) });

    expect(screen.queryByText('server')).not.toBeInTheDocument();
    expect(screen.queryByText(/\bagent\b/)).not.toBeInTheDocument();
  });

  it('shows returned as the status word of a visit that sent work back', () => {
    const view = stepView({ visits: [visitView({ attempt: 1, status: 'waiting' })] });
    header({ step: 'checks', view, visit: view.visits[0], attempt: 0, attempts: 1, label: 'returned' });

    expect(screen.getByText(/returned/)).toBeInTheDocument();
  });

  it('offers Retry on a failed step and no button on a returned one', () => {
    const onReplay = vi.fn();
    header({ onReplay, label: 'failed' });

    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('offers no way to run a returned step again', () => {
    header({ onReplay: vi.fn(), label: 'returned' });

    expect(screen.queryByRole('button', { name: /Retry|Run again/ })).toBeNull();
  });

  it('shows a returned attempt number as a neutral button, with no state icon', () => {
    const view = stepView({
      visits: [visitView({ id: 1, attempt: 1, status: 'waiting' }), visitView({ id: 2, attempt: 2, status: 'done' })],
    });
    header({ step: 'checks', view, visit: view.visits[0], attempt: 0, label: 'returned' });

    const first = screen.getByRole('button', { name: '1' });
    expect(first).not.toHaveStyle({ color: createTheme().palette.error.main });
    expect(first.querySelector('svg')).toBeNull();
  });

  it('keeps the model id in mono and the rest of the line in the UI font', () => {
    const view = stepView({
      descriptor: {
        name: 'implement',
        kind: 'agent',
        agent: { runtime: 'claude', model: 'opus', mode: 'agent', tools: 'write', timeLimitMs: 1, session: 'fresh' },
      },
      visits: [visitView({ model: null })],
    });
    header({ view, visit: view.visits[0], attempt: 0, attempts: 1 });

    expect(screen.getByText('opus')).toHaveStyle({ fontFamily: 'var(--font-mono)' });
    expect(screen.getByText('implement')).not.toHaveStyle({ fontFamily: 'var(--font-mono)' });
  });
});
