import { act, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDoneLately, getFlow, listRuns } from '../../../../lib/endpoints/endpoints';
import { fakeSocket, receive, resetFakeSocket } from '../../../../test/environment/fake-socket';
import { doneItem, mergedRun } from '../../../../test/fixtures/overview-fixtures';
import { DoneLately } from './done-lately';
import { PartsWrapper } from '../test-wrapper.spec-helpers';

vi.mock('../../../../lib/endpoints/endpoints', () => ({ getDoneLately: vi.fn(), getFlow: vi.fn(), listRuns: vi.fn() }));
vi.mock('../../../../lib/live', async () => (await import('../../../../test/environment/fake-socket')).fakeLive());

beforeEach(() => {
  vi.resetAllMocks();
  resetFakeSocket();
});

describe('DoneLately', () => {
  it('shows five lines of seven done runs, each opening its run, the merge request as one more link from the item', async () => {
    vi.mocked(getDoneLately).mockResolvedValue(
      Array.from({ length: 5 }, (_, index) =>
        doneItem(
          mergedRun(`run-${index + 1}`),
          index === 0
            ? { fixes: 2, mergeRequest: 'https://example.test/run-1/pull/1' }
            : index === 1
              ? { fixes: 1 }
              : {},
        ),
      ),
    );
    render(<DoneLately />, { wrapper: PartsWrapper });
    const lines = await screen.findAllByRole('listitem');
    expect(lines).toHaveLength(5);
    const first = lines[0];
    expect(within(first).getByText('run-1 · task')).toBeInTheDocument();
    expect(within(first).getByText('2 fixes')).toBeInTheDocument();
    expect(within(lines[1]).getByText('1 fix')).toBeInTheDocument();
    expect(within(lines[2]).getByText('0 fixes')).toBeInTheDocument();
    expect(within(first).getByText('Title of run-1').closest('a')).toHaveAttribute('href', '/runs/run-1');
    expect(within(first).getByText('12h 04m')).toBeInTheDocument();
    expect(within(first).getByText('$1.50')).toBeInTheDocument();
    expect(within(first).getByRole('link', { name: 'Merge request' })).toHaveAttribute(
      'href',
      'https://example.test/run-1/pull/1',
    );
    expect(within(lines[1]).queryByRole('link', { name: 'Merge request' })).not.toBeInTheDocument();
    expect(getFlow).not.toHaveBeenCalled();
  });

  it('says an epic of its tasks, and scrolls its table inside its card', async () => {
    vi.mocked(getDoneLately).mockResolvedValue([doneItem(mergedRun('epic-1'), { kind: 'epic', tasks: 4, fixes: 5 })]);
    render(<DoneLately />, { wrapper: PartsWrapper });
    const line = (await screen.findByText('Title of epic-1')).closest('li') as HTMLElement;
    expect(within(line).getByText('epic-1 · epic of 4 tasks')).toBeInTheDocument();
    expect(within(line).getByText('5 fixes')).toBeInTheDocument();
    expect(screen.getByTestId('done-scroll')).toHaveStyle({ overflowX: 'auto' });
  });

  it('says an epic of one task by its kind, not its count, and a task as a task', async () => {
    vi.mocked(getDoneLately).mockResolvedValue([
      doneItem(mergedRun('epic-1'), { kind: 'epic', tasks: 1 }),
      doneItem(mergedRun('run-2'), { kind: 'task', tasks: 1 }),
    ]);
    render(<DoneLately />, { wrapper: PartsWrapper });
    expect(await screen.findByText('epic-1 · epic of 1 task')).toBeInTheDocument();
    expect(screen.getByText('run-2 · task')).toBeInTheDocument();
  });

  it('says that nothing is done yet, under its heading, when there is no done run', async () => {
    vi.mocked(getDoneLately).mockResolvedValue([]);
    render(<DoneLately />, { wrapper: PartsWrapper });
    expect(await screen.findByText('Nothing done yet')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Done lately' })).toBeInTheDocument();
  });

  it('shows an accepted milestone as one epic line that opens its backlog, with its tasks and fixes', async () => {
    const task = mergedRun('task-b', { usd: 5, durationMs: 4 * 3_600_000 });
    vi.mocked(getDoneLately).mockResolvedValue([
      doneItem(task, {
        key: 'shop/3',
        title: 'Checkout',
        link: { backlog: 'shop' },
        runKeys: ['task-a', 'task-b'],
        tasks: 2,
        fixes: 3,
        kind: 'milestone',
        milestone: true,
      }),
    ]);
    render(<DoneLately />, { wrapper: PartsWrapper });
    const line = (await screen.findByText('Checkout')).closest('li') as HTMLElement;
    expect(within(line).getByText('4h 00m')).toBeInTheDocument();
    expect(within(line).getByText('$5.00')).toBeInTheDocument();
    expect(within(line).getByText('shop/3 · epic of 2 tasks')).toBeInTheDocument();
    expect(within(line).getByText('3 fixes')).toBeInTheDocument();
    expect(within(line).getByText('Checkout').closest('a')).toHaveAttribute('href', '/backlogs/shop');
    expect(within(line).queryByRole('link', { name: 'Merge request' })).not.toBeInTheDocument();
  });

  it('shows placeholders before the lists arrive and a line when they fail', async () => {
    vi.mocked(getDoneLately).mockReturnValue(new Promise(() => undefined));
    const { unmount } = render(<DoneLately />, { wrapper: PartsWrapper });
    expect(screen.getAllByTestId('done-placeholder')).not.toHaveLength(0);
    unmount();
    vi.mocked(getDoneLately).mockRejectedValue(new Error('down'));
    render(<DoneLately />, { wrapper: PartsWrapper });
    expect(await screen.findByText('Could not load what got done.')).toBeInTheDocument();
  });

  it('reads once when it opens and never asks the run list', async () => {
    vi.mocked(getDoneLately).mockResolvedValue([doneItem(mergedRun('run-1'))]);
    render(<DoneLately />, { wrapper: PartsWrapper });
    await screen.findByText('Title of run-1');
    expect(getDoneLately).toHaveBeenCalledTimes(1);
    expect(listRuns).not.toHaveBeenCalled();
    expect(getFlow).not.toHaveBeenCalled();
  });

  it('shows the lines of a done event with no read', async () => {
    vi.mocked(getDoneLately).mockResolvedValue([doneItem(mergedRun('run-1'))]);
    render(<DoneLately />, { wrapper: PartsWrapper });
    await screen.findByText('Title of run-1');

    act(() => receive('done', { items: [doneItem(mergedRun('run-2')), doneItem(mergedRun('run-1'))] }));

    expect(await screen.findByText('Title of run-2')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Title of run-2');
    expect(getDoneLately).toHaveBeenCalledTimes(1);
  });

  it('does not let a read that was on its way overwrite the lines of a done event', async () => {
    let answer: (items: Awaited<ReturnType<typeof getDoneLately>>) => void = () => undefined;
    vi.mocked(getDoneLately).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<DoneLately />, { wrapper: PartsWrapper });

    act(() => receive('done', { items: [doneItem(mergedRun('run-2'))] }));
    await screen.findByText('Title of run-2');
    await act(async () => answer([doneItem(mergedRun('run-1'))]));

    expect(screen.getByText('Title of run-2')).toBeInTheDocument();
    expect(screen.queryByText('Title of run-1')).not.toBeInTheDocument();
  });

  it('reads again after a reconnect', async () => {
    vi.mocked(getDoneLately).mockResolvedValue([doneItem(mergedRun('run-1'))]);
    render(<DoneLately />, { wrapper: PartsWrapper });
    await screen.findByText('Title of run-1');
    act(() => receive('connect'));
    vi.mocked(getDoneLately).mockResolvedValue([doneItem(mergedRun('run-3'))]);

    act(() => receive('disconnect'));
    act(() => receive('connect'));

    expect(await screen.findByText('Title of run-3')).toBeInTheDocument();
  });

  it('keeps the lines shown when a read fails, and reads again on the next connect', async () => {
    vi.mocked(getDoneLately).mockResolvedValue([doneItem(mergedRun('run-1'))]);
    render(<DoneLately />, { wrapper: PartsWrapper });
    await screen.findByText('Title of run-1');
    act(() => receive('connect'));
    vi.mocked(getDoneLately).mockRejectedValue(new Error('down'));
    act(() => receive('connect'));
    await vi.waitFor(() => expect(getDoneLately).toHaveBeenCalledTimes(2));
    await act(async () => undefined);

    expect(screen.getByText('Title of run-1')).toBeInTheDocument();
    expect(screen.queryByText('Could not load what got done.')).not.toBeInTheDocument();
    vi.mocked(getDoneLately).mockResolvedValue([doneItem(mergedRun('run-4'))]);
    act(() => receive('connect'));
    expect(await screen.findByText('Title of run-4')).toBeInTheDocument();
  });

  it('reads again on the first connect after a read that failed', async () => {
    vi.mocked(getDoneLately).mockRejectedValueOnce(new Error('down'));
    vi.mocked(getDoneLately).mockResolvedValue([doneItem(mergedRun('run-1'))]);
    render(<DoneLately />, { wrapper: PartsWrapper });
    await screen.findByText('Could not load what got done.');

    act(() => receive('connect'));

    expect(await screen.findByText('Title of run-1')).toBeInTheDocument();
    expect(fakeSocket.listenerCount('done')).toBe(1);
  });
});
