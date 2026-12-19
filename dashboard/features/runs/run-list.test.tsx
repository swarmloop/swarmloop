import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@contract/reasons/error-codes';
import type { RunSummary } from '@contract/api';
import { epicFigures } from '@contract/steps/epic-figures';
import { hoursMinutes, money } from '../../lib/format/format';
import { runSummary } from '../../test/fixtures/fixtures';
import { mediaWidth } from '../../test/environment/viewport';
import { epicOfThree, listCounts, listRun, renderList, STATE_RUNS, YESTERDAY } from './run-list.spec-helpers';

vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());
vi.mock('../../lib/endpoints/endpoints', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  listRuns: vi.fn(),
}));

function list(overrides: Parameters<typeof renderList>[1] = {}) {
  return renderList([runSummary()], overrides);
}

describe('RunList', () => {
  it('shows the header with the active count and the link to every run', () => {
    renderList([STATE_RUNS[0].run], { counts: listCounts([], { active: 7 }) });

    expect(screen.getByRole('heading', { name: 'Active runs 7' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'All runs →' })).toHaveAttribute('href', '/runs?show=all');
    expect(screen.getByText('7')).toHaveStyle({ fontFamily: 'var(--font-mono)' });
    expect(screen.getByRole('heading', { name: 'Active runs 7' })).toHaveStyle({ fontWeight: '600' });
  });

  it('has no filter field and no tabs', () => {
    list();

    expect(screen.queryByPlaceholderText('Filter runs')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Active|Done|All|Planned) \d/ })).not.toBeInTheDocument();
  });

  it('puts the runs that need you first, then the working ones, with the server counts', () => {
    const working = STATE_RUNS[0].run;
    const asking = STATE_RUNS[1].run;
    const failed = STATE_RUNS[5].run;
    renderList([working, asking, failed], { counts: listCounts([], { 'needs-you': 5, working: 9 }) });

    const sections = screen.getAllByRole('region').map((section) => section.getAttribute('aria-label'));
    expect(sections).toEqual(['Needs you', 'Working']);
    const needs = within(screen.getByRole('region', { name: 'Needs you' }));
    expect(screen.getByText('Needs you 5')).toHaveStyle({ color: 'rgb(211, 47, 47)' });
    expect(screen.getByText('Working 9')).toHaveStyle({ color: 'rgba(0, 0, 0, 0.6)' });
    expect(needs.getAllByText(/ run$/).map((node) => node.textContent)).toEqual(['Answer run', 'Failed run']);
    expect(within(screen.getByRole('region', { name: 'Working' })).getByText('Working run')).toBeInTheDocument();
  });

  it('links Planned and Done with the server counts to the Runs page', () => {
    list({ counts: listCounts([], { planned: 4, done: 12 }) });

    expect(screen.getByRole('link', { name: 'Planned 4' })).toHaveAttribute('href', '/runs?show=planned');
    expect(screen.getByRole('link', { name: 'Done 12' })).toHaveAttribute('href', '/runs?show=done');
    expect(screen.getByText('12')).toHaveStyle({ color: 'rgba(0, 0, 0, 0.87)' });
    expect(screen.getByRole('link', { name: 'Done 12' })).toHaveStyle({ color: 'rgba(0, 0, 0, 0.6)' });
  });

  it('says Nothing running with a link to the done runs', () => {
    renderList([]);

    expect(screen.getByText(/^Nothing running/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Show done runs' })).toHaveAttribute('href', '/runs?show=done');
  });

  it('shows skeleton rows and no empty text while the list loads', () => {
    renderList([], { loaded: false });

    expect(screen.getByLabelText('Loading runs')).toBeInTheDocument();
    expect(screen.queryByText(/^Nothing running/)).not.toBeInTheDocument();
  });

  it("shows no counts while the list loads, so another view's figures are never drawn", () => {
    renderList([], { loaded: false, counts: listCounts([], { active: 5, planned: 2, done: 9 }) });

    expect(screen.getByRole('heading', { name: 'Active runs' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Planned' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Done' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Working' })).not.toBeInTheDocument();
  });

  it('says what failed with Retry instead of a skeleton that never ends', async () => {
    const user = userEvent.setup({ delay: null });
    const props = renderList([], { loaded: false, error: 'boom' });

    expect(screen.getByText('Runs could not be loaded: boom')).toBeInTheDocument();
    expect(screen.queryByLabelText('Loading runs')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(props.onRetry).toHaveBeenCalled();
  });

  it('opens a run by its key when its row is clicked', async () => {
    const user = userEvent.setup({ delay: null });
    const props = list();

    await user.click(screen.getByText('Run one'));

    expect(props.onOpen).toHaveBeenCalledWith('run-1');
  });

  it('removes a run from its remove icon without opening it', async () => {
    const user = userEvent.setup({ delay: null });
    const props = list();

    fireEvent.mouseEnter(screen.getByText('Run one'));
    await user.click(screen.getByRole('button', { name: 'Remove Run one' }));

    expect(props.onRemove).toHaveBeenCalledWith(runSummary());
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  describe('subtasks', () => {
    const parent = { ...runSummary(), key: 'p-1', name: 'Parent run', title: 'Parent run', status: 'running', usd: 2 };
    const child = {
      ...runSummary(),
      key: 'p-1-t1',
      name: 'Child one',
      title: 'Child one',
      status: 'waiting',
      usd: 0.5,
      parentKey: 'p-1',
      taskId: 't1',
    };

    it('lists a subtask under its parent, indented, with its own cost', async () => {
      const user = userEvent.setup({ delay: null });
      renderList([parent, child]);

      await user.click(screen.getByRole('button', { name: 'Expand subtasks of Parent run' }));

      const tree = screen.getByRole('list', { name: 'Tasks of Parent run' }).parentElement as HTMLElement;
      expect(parseFloat(getComputedStyle(tree).marginLeft)).toBeGreaterThan(0);
      const row = (name: string) => screen.getByText(name).closest('li');
      expect(row('Child one')).toHaveTextContent('$0.50');
      expect(row('Parent run')).toHaveTextContent('$2.00');
      expect(row('Parent run')).not.toHaveTextContent('$2.50');
    });

    it('marks a waiting subtask', () => {
      const waiting = {
        ...child,
        state: 'waiting' as const,
        stateReason: { code: 'NEEDS_ANSWERS', message: 'Open questions', on: 'person' as const },
      };
      renderList([{ ...parent, tasksNeedLook: true }, waiting]);

      expect(screen.getByRole('img', { name: /^Waiting for you/ })).toBeInTheDocument();
      expect(screen.queryByText('waiting')).not.toBeInTheDocument();
    });

    it('expands the subtasks while the parent is not done and collapses them once it is', () => {
      const done = { ...parent, status: 'done' };
      renderList([done, child]);

      expect(screen.queryByText('Child one')).not.toBeInTheDocument();
    });

    it('toggles the subtasks from the arrow, over the default', async () => {
      const user = userEvent.setup({ delay: null });
      renderList([parent, child]);
      expect(screen.queryByText('Child one')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Expand subtasks of Parent run' }));
      expect(screen.getByText('Child one')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Collapse subtasks of Parent run' }));
      expect(screen.queryByText('Child one')).not.toBeInTheDocument();
    });

    it('opens a collapsed done parent from the arrow', async () => {
      const user = userEvent.setup({ delay: null });
      const done = { ...parent, status: 'done' };
      renderList([done, child]);

      await user.click(screen.getByRole('button', { name: 'Expand subtasks of Parent run' }));

      expect(screen.getByText('Child one')).toBeInTheDocument();
    });

    it('shows a subtask whose parent is not in the list as a top-level run', () => {
      renderList([child]);

      expect(screen.getByText('Child one')).toBeInTheDocument();
      expect(screen.getByRole('img', { name: 'Working' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /subtasks of/ })).not.toBeInTheDocument();
    });
  });

  describe('every state', () => {
    it('keeps the delete out of the accessible tree until the row is hovered or focused', async () => {
      const user = userEvent.setup({ delay: null });
      renderList([STATE_RUNS[0].run]);
      const remove = () => screen.getByLabelText('Remove Working run');
      const button = remove();
      expect(button).not.toBeVisible();
      expect(button).toHaveAttribute('tabindex', '-1');
      expect(screen.queryByRole('button', { name: 'Remove Working run' })).not.toBeInTheDocument();

      await user.hover(screen.getByText('Working run'));
      expect(remove()).toBe(button);
      expect(button).toBeVisible();

      await user.unhover(screen.getByText('Working run'));
      expect(button).not.toBeVisible();

      await user.tab();
      await user.tab();
      expect(screen.getByText('Working run').closest('[data-nav]')).toHaveFocus();
      expect(button).toBeVisible();
      await user.tab();
      expect(button).toHaveFocus();
    });

    it('offers a ⋯ menu with Remove where there is no hover', async () => {
      const user = userEvent.setup({ delay: null });
      const touch = vi.spyOn(window, 'matchMedia').mockImplementation(
        (query: string) =>
          ({
            matches: query === '(hover: none)',
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          }) as unknown as MediaQueryList,
      );
      try {
        const props = renderList([STATE_RUNS[0].run]);

        await user.click(screen.getByRole('button', { name: 'More actions for Working run' }));
        await user.keyboard('{ArrowDown}');
        expect(screen.getByRole('menuitem', { name: 'Remove' })).toHaveFocus();
        await user.click(screen.getByRole('menuitem', { name: 'Remove' }));

        expect(props.onRemove).toHaveBeenCalledWith(STATE_RUNS[0].run);
        expect(props.onOpen).not.toHaveBeenCalled();
      } finally {
        touch.mockRestore();
      }
    });

    it('moves focus with the arrow keys across rows and opens the focused one with Enter', async () => {
      const { parent, running, blocked, merged } = epicOfThree();
      const other = listRun({ key: 'x-1', name: 'Other run', updatedAt: YESTERDAY });
      const props = renderList([parent, blocked, running, merged, other]);
      const press = (key: string, times = 1) => {
        for (let count = 0; count < times; count += 1) fireEvent.keyDown(document.activeElement!, { key });
      };

      screen.getByText('Epic parent').closest<HTMLElement>('[data-nav]')?.focus();
      press('ArrowDown');
      expect(screen.getByText('Task C').closest('[data-nav]')).toHaveFocus();
      press('ArrowDown', 2);
      expect(screen.getByRole('button', { name: /^✓ 1 merged/ })).toHaveFocus();
      press('ArrowDown');
      expect(screen.getByText('Other run').closest('[data-nav]')).toHaveFocus();
      press('Enter');
      expect(props.onOpen).toHaveBeenCalledWith('x-1');
      press('ArrowUp', 3);
      expect(screen.getByText('Task C').closest('[data-nav]')).toHaveFocus();
    });
  });

  describe('an epic of three tasks', () => {
    const { parent, merged, running, blocked } = epicOfThree();
    const epic = [parent, blocked, merged, running];
    const group = () => within(screen.getByRole('list', { name: 'Tasks of Epic parent' }));

    it('shows the epic total and the task summary, with one bar segment per group', () => {
      renderList(epic);

      const line = screen.getByText('2 h 6 min').parentElement;
      expect(line).toHaveTextContent('$14.88');
      expect(line).toHaveTextContent('3 tasks · 1 merged · 1 blocked');
      const bar = screen.getByRole('img', { name: '1 of 3 tasks merged: done 1, running 1, waiting 0, blocked 1' });
      expect(within(bar).getByTestId('segments-track')).toHaveStyle({ height: '3px' });
    });

    it("takes an epic row's figures from epicFigures, with their parts in the tooltips and no total or this run", async () => {
      const user = userEvent.setup({ delay: null });
      const figures = epicFigures(
        { epicUsd: 14.88, ownUsd: 1, epicMs: 126 * 60_000, taskCount: 3, workedMs: null },
        { money, duration: hoursMinutes },
      );
      renderList(epic);

      const line = screen.getByText(figures.time).parentElement;
      expect(line).toHaveTextContent(`${figures.time} · ${figures.money}`);
      await user.hover(within(line as HTMLElement).getByText(figures.money));
      expect(await screen.findByRole('tooltip')).toHaveTextContent(figures.moneyTip);
      expect(screen.queryByText(/\btotal\b|this run/)).not.toBeInTheDocument();
    });

    it('opens by itself for a blocked task and lists the open tasks in plan order, one line each', () => {
      renderList(epic);

      expect(screen.getByRole('button', { name: 'Collapse subtasks of Epic parent' })).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      expect(
        group()
          .getAllByText(/^(Task [ABC]|✓ 1 merged)$/)
          .map((node) => node.textContent),
      ).toEqual(['Task C', 'Task B', '✓ 1 merged']);
      expect(group().getAllByRole('listitem')).toHaveLength(3);
      expect(group().getByText('$0.50')).toBeInTheDocument();
      expect(group().queryByText(/Nov|\d:\d\d|abcdef/)).not.toBeInTheDocument();
    });

    it('hangs the open tasks under the parent, indented, along a guide line that closes with them', async () => {
      const user = userEvent.setup({ delay: null });
      renderList(epic);

      const tasks = screen.getByRole('list', { name: 'Tasks of Epic parent' });
      const guide = screen.getByTestId('guide-line');
      const parentRow = screen.getByText('Epic parent').closest('li') as HTMLElement;
      expect(guide.parentElement).toBe(tasks.parentElement);
      expect(parentRow.compareDocumentPosition(guide) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(parseFloat(getComputedStyle(guide.parentElement as HTMLElement).marginLeft)).toBeGreaterThan(0);

      await user.click(screen.getByRole('button', { name: 'Collapse subtasks of Epic parent' }));

      expect(screen.queryByTestId('guide-line')).not.toBeInTheDocument();
    });

    it('lists a task waiting for a person with the blocked ones, ahead of the running tasks and of one paused by a limit', () => {
      const waiting = (id: string, index: number, stateReason: RunSummary['stateReason']) =>
        listRun({
          key: `e-1-${id}`,
          name: `Task ${id}`,
          parentKey: 'e-1',
          taskId: id,
          status: 'waiting',
          state: 'waiting',
          stateReason,
          task: { index, status: 'running' },
        });
      const paused = waiting('D', 3, {
        code: ERROR_CODES.RUNTIME_LIMIT,
        message: 'Usage limit',
        limit: { runtime: 'claude', resumesAt: '2026-11-12T15:00:00.000Z' },
      });
      const asking = waiting('E', 4, { code: 'NEEDS_ANSWERS', message: 'Questions are open' });
      renderList([parent, paused, running, asking]);

      expect(
        group()
          .getAllByText(/^Task [A-E]$/)
          .map((node) => node.textContent),
      ).toEqual(['Task E', 'Task B', 'Task D']);
    });

    it('shows the delete of a task only on hover', async () => {
      const user = userEvent.setup({ delay: null });
      renderList(epic);
      const remove = screen.getByLabelText('Remove Task C');
      expect(remove).not.toBeVisible();
      expect(remove).toHaveAttribute('tabindex', '-1');

      await user.hover(screen.getByText('Task C'));

      expect(remove).toBeVisible();
    });

    it('does not mute a blocked task', () => {
      renderList(epic);

      const color = (name: string) => getComputedStyle(screen.getByText(name)).color;
      expect(color('Task C')).toBe(getComputedStyle(group().getByRole('img', { name: /^Failed/ })).color);
      expect(color('Task B')).not.toBe(color('Task C'));
    });

    it('opens the merged tasks from the ✓ line', async () => {
      const user = userEvent.setup({ delay: null });
      renderList(epic);
      expect(screen.queryByText('Task A')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: '✓ 1 merged' }));

      expect(screen.getByText('Task A')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '✓ 1 merged' })).not.toBeInTheDocument();
    });

    it('never styles an open parent as selected, and gives a selected task the accent', async () => {
      const user = userEvent.setup({ delay: null });
      renderList(epic, { selected: 'e-1' });
      const row = () => screen.getByText('Epic parent').closest('[data-nav]');
      expect(row()).not.toHaveClass('Mui-selected');

      await user.click(screen.getByRole('button', { name: 'Collapse subtasks of Epic parent' }));
      expect(row()).toHaveClass('Mui-selected');
    });

    it('gives a selected task the selected look', () => {
      renderList(epic, { selected: 'e-1-C' });

      expect(screen.getByText('Task C').closest('[data-nav]')).toHaveClass('Mui-selected');
      expect(screen.getByText('Task B').closest('[data-nav]')).not.toHaveClass('Mui-selected');
    });

    it('points the toggle right when closed and down when open', async () => {
      const user = userEvent.setup({ delay: null });
      renderList([{ ...parent, tasksNeedLook: false }, running]);

      const toggle = screen.getByRole('button', { name: 'Expand subtasks of Epic parent' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle.querySelector('[data-direction="right"]')).not.toBeNull();
      expect(getComputedStyle(toggle.querySelector('svg')!).transform).toBe('none');

      await user.click(toggle);

      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(toggle.querySelector('[data-direction="down"]')).not.toBeNull();
      expect(getComputedStyle(toggle.querySelector('svg')!).transform).toBe('rotate(90deg)');
    });
  });
});

describe('RunList at 375 px', () => {
  mediaWidth(375);

  it('offers the ⋯ menu without a hover query, as a touch-sized button, and Remove asks to remove', async () => {
    const user = userEvent.setup({ delay: null });
    const props = renderList([STATE_RUNS[0].run]);

    const button = screen.getByRole('button', { name: 'More actions for Working run' });
    expect(button).toHaveStyle({ minWidth: '40px', minHeight: '40px' });
    await user.click(button);
    await user.click(screen.getByRole('menuitem', { name: 'Remove' }));

    expect(props.onRemove).toHaveBeenCalledWith(STATE_RUNS[0].run);
  });
});
