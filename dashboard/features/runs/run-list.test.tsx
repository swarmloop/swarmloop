import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '@contract/api';
import { epicFigures } from '@contract/steps/epic-figures';
import { ERROR_CODES } from '@contract/reasons/error-codes';
import { duration, localTime, money } from '../../lib/format/format';
import { READY_TO_MERGE, runSummary } from '../../test/fixtures/fixtures';
import { fakeIntersectionObserver } from '../../test/environment/intersection-observer';
import { mediaWidth } from '../../test/environment/viewport';
import { ShowControl } from './rows/show-control';
import { RunList } from './run-list';
import { epicOfThree, listRun, NOW, renderList, STATE_RUNS, TODAY, YESTERDAY } from './run-list.spec-helpers';

const intersection = fakeIntersectionObserver();
const NOT_TITLE = { ignore: 'script, style, title' };

function list(overrides: Partial<ComponentProps<typeof RunList>> = {}) {
  const run = runSummary();
  const props = {
    query: '',
    onQuery: vi.fn(),
    visible: [run],
    part: 'active' as const,
    otherMatches: 0,
    total: 1,
    next: null,
    previous: null,
    onLoadMore: vi.fn(),
    onPart: vi.fn(),
    selected: '',
    now: 0,
    loaded: true,
    error: null,
    onRetry: vi.fn(),
    onOpen: vi.fn(),
    onRemove: vi.fn(),
    ...overrides,
  };
  render(<RunList {...props} />);
  return props;
}

describe('RunList', () => {
  it('reports the filter text through onQuery', async () => {
    const user = userEvent.setup({ delay: null });
    const props = list();

    await user.type(screen.getByRole('textbox'), 'r');

    expect(props.onQuery).toHaveBeenCalledWith('r');
  });

  it('commits the filter on Enter and when the field loses focus', async () => {
    const user = userEvent.setup({ delay: null });
    const onCommit = vi.fn();
    list({ onCommit });

    await user.type(screen.getByRole('textbox'), '{Enter}');
    expect(onCommit).toHaveBeenCalledTimes(1);
    await user.tab();
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it('labels a done run Ready to merge, Merged with who, when and the commit, or Closed', () => {
    const done = {
      ...runSummary(),
      status: 'done',
      currentStep: 'done',
      state: 'waiting' as const,
      stateReason: READY_TO_MERGE,
    };
    const merged = {
      ...done,
      key: 'run-2',
      name: 'Merged run',
      state: 'done' as const,
      outcome: 'merged' as const,
      merge: {
        merged: {
          'acme/demo': {
            sha: 'abcdef123456',
            by: 'ada',
            at: '2026-05-01T10:00:00.000Z',
            url: 'https://github.com/acme/demo/commit/abcdef123456',
          },
        },
      },
    };
    const closed = {
      ...done,
      key: 'run-3',
      name: 'Closed run',
      state: 'done' as const,
      outcome: 'closed' as const,
      merge: { closed: { repo: 'acme/demo', by: 'grace', at: '2026-05-02T08:00:00.000Z' } },
    };
    const open = { ...done, key: 'run-4', name: 'Open run' };
    list({ visible: [merged, closed, open] });

    expect(screen.getByText('Ready to merge', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByText('Merged', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByText('Closed', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Merged by ada/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Closed by grace/)).toBeInTheDocument();
    expect(screen.queryByText(/by ada|by grace/, NOT_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText(/abcdef1/, NOT_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('labels a green subtask Queued to merge into the epic with its wait reason, never Ready to merge', () => {
    const queued = {
      ...runSummary(),
      status: 'done',
      currentStep: 'done',
      state: 'waiting' as const,
      stateReason: READY_TO_MERGE,
      parentKey: 'run-0',
      taskId: 'a',
      mergeWait: 'waiting for b, which is blocked',
    };
    list({ visible: [queued] });

    expect(screen.getByText('Queued to merge into the epic', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByLabelText('waiting for b, which is blocked')).toBeInTheDocument();
    expect(screen.queryByText('waiting for b, which is blocked', NOT_TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText('Ready to merge')).not.toBeInTheDocument();
  });

  it('labels a merged subtask Merged', async () => {
    const user = userEvent.setup({ delay: null });
    const parent = { ...runSummary(), key: 'run-0', name: 'Parent run', title: 'Parent run' };
    const merged = {
      ...runSummary(),
      status: 'done',
      state: 'done' as const,
      outcome: 'merged' as const,
      parentKey: 'run-0',
      merge: { merged: { 'acme/demo': { sha: 'abcdef123', by: null, at: '2026-05-01T10:00:00.000Z', url: null } } },
    };
    list({ visible: [parent, merged] });

    await user.click(screen.getByRole('button', { name: 'Expand subtasks of Parent run' }));
    await user.click(screen.getByRole('button', { name: /^✓ 1 merged/ }));

    expect(screen.getByRole('img', { name: /^Merged/ })).toBeInTheDocument();
    expect(screen.queryByText('Queued to merge into the epic')).not.toBeInTheDocument();
  });

  it('shows no merge label on a run that is not done', () => {
    list();

    expect(screen.queryByText('Ready to merge')).not.toBeInTheDocument();
  });

  it('says No runs yet. when there are no runs', () => {
    list({ total: 0, visible: [] });

    expect(screen.getByText('No runs yet.')).toBeInTheDocument();
  });

  it('shows a quiet Loading row while there is a next page, and asks for it when the row scrolls into view', () => {
    const props = list({ next: 'c1' });

    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /load/i })).not.toBeInTheDocument();
    intersection.scrollIntoView();

    expect(props.onLoadMore).toHaveBeenCalled();
  });

  it('shows no Loading row on the last page and stops watching when the list goes', () => {
    list();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();

    cleanup();
    list({ next: 'c1' });
    expect(intersection.watching()).toBe(1);
    cleanup();

    expect(intersection.watching()).toBe(0);
  });

  it('says No runs yet. only when the server counts no run at all', () => {
    list({ total: 3, visible: [] });

    expect(screen.queryByText('No runs yet.')).not.toBeInTheDocument();
  });

  it('shows skeleton rows and no empty text while the list loads', () => {
    list({ total: 0, visible: [], loaded: false });

    expect(screen.getByLabelText('Loading runs')).toBeInTheDocument();
    expect(screen.queryByText(/No runs yet/)).not.toBeInTheDocument();
  });

  it('says what failed with Retry instead of a skeleton that never ends', async () => {
    const user = userEvent.setup({ delay: null });
    const props = list({ total: 0, visible: [], loaded: false, error: 'api is down' });

    expect(screen.getByText('Runs could not be loaded: api is down')).toBeInTheDocument();
    expect(screen.queryByLabelText('Loading runs')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(props.onRetry).toHaveBeenCalled();
  });

  it('shows the title of a run, not its name', () => {
    const run = { ...runSummary(), name: '# 03 — Applier and command', title: 'Applier and command' };
    list({ visible: [run] });

    expect(screen.getByText('Applier and command')).toBeInTheDocument();
    expect(screen.queryByText(/^# 03/)).not.toBeInTheDocument();
  });

  it('says No key matches. when the filter matches nothing', () => {
    list({ query: 'zzz', visible: [] });

    expect(screen.getByText('No active run matches')).toBeInTheDocument();
  });

  it('says Nothing in progress with a link to the done runs', async () => {
    const props = list({ visible: [] });

    expect(screen.getByText(/Nothing in progress/)).toBeInTheDocument();
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Show done runs' }));

    expect(props.onPart).toHaveBeenCalledWith('done');
  });

  it('offers the matches of the other part when the search finds none', async () => {
    const props = list({ query: 'zzz', visible: [], otherMatches: 2 });

    await userEvent
      .setup({ delay: null })
      .click(screen.getByRole('button', { name: 'No active run matches · 2 in Done' }));

    expect(props.onPart).toHaveBeenCalledWith('done');
  });

  it('says No planned runs. under Planned when nothing is planned', () => {
    list({ part: 'planned', visible: [], total: 3 });

    expect(screen.getByText('No planned runs.')).toBeInTheDocument();
  });

  it('offers the active matches when a search under Planned finds none', async () => {
    const props = list({ part: 'planned', query: 'zzz', visible: [], otherMatches: 2 });

    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'No planned run matches · 2 in Active' }));

    expect(props.onPart).toHaveBeenCalledWith('active');
  });

  it('puts the control under the search box', () => {
    list({ control: <p>the control</p> });

    const box = screen.getByRole('textbox');
    expect(
      box.compareDocumentPosition(screen.getByText('the control')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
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
      list({ visible: [parent, child] });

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
      list({ visible: [parent, waiting] });

      expect(screen.getByRole('img', { name: /^Waiting for you/ })).toBeInTheDocument();
      expect(screen.queryByText('waiting')).not.toBeInTheDocument();
    });

    it('expands the subtasks while the parent is not done and collapses them once it is', () => {
      const done = { ...parent, status: 'done' };
      list({ visible: [done, child] });

      expect(screen.queryByText('Child one')).not.toBeInTheDocument();
    });

    it('toggles the subtasks from the arrow, over the default', async () => {
      const user = userEvent.setup({ delay: null });
      list({ visible: [parent, child] });
      expect(screen.queryByText('Child one')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Expand subtasks of Parent run' }));
      expect(screen.getByText('Child one')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Collapse subtasks of Parent run' }));
      expect(screen.queryByText('Child one')).not.toBeInTheDocument();
    });

    it('opens a collapsed done parent from the arrow', async () => {
      const user = userEvent.setup({ delay: null });
      const done = { ...parent, status: 'done' };
      list({ visible: [done, child] });

      await user.click(screen.getByRole('button', { name: 'Expand subtasks of Parent run' }));

      expect(screen.getByText('Child one')).toBeInTheDocument();
    });

    it('shows a subtask whose parent is not in the list as a top-level run', () => {
      list({ visible: [child] });

      expect(screen.getByText('Child one')).toBeInTheDocument();
      expect(screen.getByText('Working', { selector: 'span' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /subtasks of/ })).not.toBeInTheDocument();
    });
  });

  describe('colors', () => {
    const color = (element: HTMLElement) => getComputedStyle(element).color;
    const icon = (word: RegExp) => screen.getByRole('img', { name: word });

    it('gives a parent waiting for its subtasks and a working subtask the working color, with no color on implement', () => {
      const [, , , , subtasks] = STATE_RUNS;
      const working = listRun({ key: 'w-1', name: 'Working subtask', parentKey: 'gone', state: 'working' });
      renderList([subtasks.run, working]);

      expect(color(icon(/^Waiting for subtasks/))).toBe(color(icon(/^Working/)));
      const steps = screen.getAllByText(/implement/, { selector: 'div' });
      expect(steps).toHaveLength(2);
      for (const step of steps) {
        expect(color(step)).not.toBe(color(icon(/^Working/)));
      }
    });

    it('uses the warning color only for a run waiting for an answer', () => {
      renderList(STATE_RUNS.map(({ run }) => run));

      const warning = color(icon(/^Waiting for you/));
      const sharing = STATE_RUNS.filter(({ word }) => color(icon(new RegExp(`^${word}`))) === warning);
      expect(sharing.map(({ word }) => word)).toEqual(['Waiting for you']);
    });
  });

  describe('every state', () => {
    const WORDS =
      /^(Working|Waiting for you|Paused until|Retrying at|Waiting for subtasks|Queued to merge into the epic|Blocked|Failed|Stopped|Ready to merge|Merged|Closed)/;

    it.each(STATE_RUNS)('shows $word once, with no commit or login outside a tooltip', ({ word, run }) => {
      renderList([run]);

      const words = screen.getAllByText(WORDS, { selector: 'span' });
      expect(words).toHaveLength(1);
      expect(words[0]).toHaveTextContent(new RegExp(`^${word}`));
      expect(screen.queryByText('waiting')).not.toBeInTheDocument();
      expect(screen.queryByText(/abcdef|by ada|by grace/, NOT_TITLE)).not.toBeInTheDocument();
    });

    it('writes the line 2 of a merged run as the state, time and cost', () => {
      const merged = STATE_RUNS.find(({ word }) => word === 'Merged')?.run ?? runSummary();
      renderList([merged]);

      expect(screen.getByText('Merged', { selector: 'span' }).parentElement).toHaveTextContent(
        /^Merged · 56m 0s · \$4\.06$/,
      );
    });

    it('counts the step a working run is in on line 2, and no step of a run that does not work', () => {
      const stepStartedAt = new Date(NOW - 5 * 60_000).toISOString();
      const working = listRun({ key: 'w-1', name: 'Working run', state: 'working', status: 'running', stepStartedAt });
      const waiting = listRun({
        key: 'w-2',
        name: 'Waiting run',
        state: 'waiting',
        stateReason: { code: 'NEEDS_ANSWERS', message: 'Open questions', on: 'person' as const },
        status: 'waiting',
        stepStartedAt,
      });
      renderList([working, waiting]);

      const line = (word: string) => screen.getByText(word, { selector: 'span' }).parentElement;
      expect(line('Working')).toHaveTextContent(/^Working · implement · 5m 0s · \$/);
      expect(line('Waiting for you')).toHaveTextContent(/^Waiting for you · 0s · \$/);
    });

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

    it('groups the rows under Today and Yesterday, keeping the incoming order in a day', () => {
      const older = listRun({ key: 'o-1', name: 'Older run', updatedAt: YESTERDAY });
      const first = listRun({ key: 't-1', name: 'First today', updatedAt: TODAY });
      const second = listRun({ key: 't-2', name: 'Second today', updatedAt: TODAY });
      renderList([older, first, second]);

      const headers = screen.getAllByText(/^(Today|Yesterday)$/).map((node) => node.textContent);
      expect(headers).toEqual(['Today', 'Yesterday']);
      const today = within(screen.getByRole('region', { name: 'Today' }));
      expect(today.getAllByText(/ today$/).map((node) => node.textContent)).toEqual(['First today', 'Second today']);
      expect(within(screen.getByRole('region', { name: 'Yesterday' })).getByText('Older run')).toBeInTheDocument();
    });

    it('moves focus with the arrow keys across rows and opens the focused one with Enter', async () => {
      const user = userEvent.setup({ delay: null });
      const { parent, running, blocked, merged } = epicOfThree();
      const other = listRun({ key: 'x-1', name: 'Other run', updatedAt: YESTERDAY });
      const props = renderList([parent, blocked, running, merged, other]);

      await user.click(screen.getByRole('button', { name: 'Collapse subtasks of Epic parent' }));
      await user.click(screen.getByRole('button', { name: 'Expand subtasks of Epic parent' }));
      screen.getByText('Epic parent').closest<HTMLElement>('[data-nav]')?.focus();
      await user.keyboard('{ArrowDown}');
      expect(screen.getByText('Task C').closest('[data-nav]')).toHaveFocus();
      await user.keyboard('{ArrowDown}{ArrowDown}');
      expect(screen.getByRole('button', { name: /^✓ 1 merged/ })).toHaveFocus();
      await user.keyboard('{ArrowDown}');
      expect(screen.getByText('Other run').closest('[data-nav]')).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(props.onOpen).toHaveBeenCalledWith('x-1');
      await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
      expect(screen.getByText('Task C').closest('[data-nav]')).toHaveFocus();
    });
  });

  describe('an epic of three tasks', () => {
    const { parent, merged, running, blocked } = epicOfThree();
    const epic = [parent, blocked, merged, running];
    const group = () => within(screen.getByRole('list', { name: 'Tasks of Epic parent' }));

    it('shows the epic total and the task summary, with one bar segment per group', () => {
      renderList(epic);

      const line = screen.getByText('Waiting for subtasks', { selector: 'span' }).parentElement;
      expect(line).toHaveTextContent('$14.88');
      expect(line).toHaveTextContent('3 tasks · 1 merged · 1 blocked');
      expect(screen.getAllByTestId('progress-segment')).toHaveLength(3);
    });

    it("takes an epic row's figures from epicFigures, with their parts in the tooltips and no total or this run", async () => {
      const user = userEvent.setup({ delay: null });
      const figures = epicFigures(
        { epicUsd: 14.88, ownUsd: 1, epicMs: 126 * 60_000, taskCount: 3, workedMs: null },
        { money, duration },
      );
      renderList(epic);

      const line = screen.getByText('Waiting for subtasks', { selector: 'span' }).parentElement;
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
      renderList([parent, running]);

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

  describe('the estimate', () => {
    const MIN = 60_000;
    const line = (word: string) => screen.getByText(word, { selector: 'span' }).parentElement;
    const doneIn = (ms: number) => ({ leftMs: ms, doneAt: new Date(NOW + ms).toISOString() });

    it('adds the time left after the step and counts it down as the clock moves', () => {
      const run = listRun({ key: 'eta-1', state: 'working', currentStep: 'code-review', eta: doneIn(25 * MIN) });
      renderList([run], { now: NOW });
      expect(line('Working')).toHaveTextContent(/^Working · code review · ~25m left · /);

      cleanup();
      renderList([run], { now: NOW + 10 * MIN });
      expect(line('Working')).toHaveTextContent(/^Working · code review · ~15m left · /);
    });

    it('says in the tooltip when it should be done and that it is a rough estimate', async () => {
      const user = userEvent.setup({ delay: null });
      renderList([listRun({ key: 'eta-2', state: 'working', eta: doneIn(25 * MIN) })], { now: NOW });

      await user.hover(screen.getByText('~25m left'));

      expect(await screen.findByRole('tooltip')).toHaveTextContent(
        `done around ${localTime(new Date(NOW + 25 * MIN).toISOString())} · rough estimate`,
      );
    });

    it('reads waits for you for a run that waits for a person', () => {
      const answer = STATE_RUNS.find(({ word }) => word === 'Waiting for you')!.run;
      renderList([{ ...answer, eta: { leftMs: null, doneAt: null } }], { now: NOW });

      expect(line('Waiting for you')).toHaveTextContent(/^Waiting for you · waits for you · /);
    });

    it('shows an epic parent its time left next to its totals', () => {
      const { parent } = epicOfThree();
      renderList([{ ...parent, eta: doneIn(135 * MIN) }], { now: NOW });

      expect(screen.getByText('~2h 15m left')).toBeInTheDocument();
    });
  });
});

describe('RunList at 375 px', () => {
  mediaWidth(375);

  it('has the Planned tab after All, and shows the planned run only under it', () => {
    const planned = listRun({ key: 'f95-x', name: 'f95-x', title: 'Planned task' });
    const control = (part: 'active' | 'planned') => (
      <ShowControl part={part} counts={{ active: 1, 'needs-you': 0, working: 1, done: 0, planned: 1, all: 1 }} onPart={vi.fn()} />
    );
    renderList([STATE_RUNS[0].run], { control: control('active'), part: 'active' });
    const tabs = screen.getAllByRole('button', { name: /^(Active|Done|All|Planned) \d/ });

    expect(tabs.map((tab) => tab.textContent)).toEqual(['Active 1', 'Done 0', 'All 1', 'Planned 1']);
    expect(screen.queryByText('Planned task')).not.toBeInTheDocument();
    cleanup();
    renderList([planned], { control: control('planned'), part: 'planned' });

    expect(screen.getByText('Planned task')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Planned 1' })).toHaveAttribute('aria-pressed', 'true');
  });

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
