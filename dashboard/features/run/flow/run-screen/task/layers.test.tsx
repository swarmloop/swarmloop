import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RunSummary, TaskEntry } from '@contract/api';
import type { RunState } from '@contract/states/run-state';
import type { SubtaskStatus } from '@contract/steps/subtask';
import { nested } from '@contract/views/run-list';
import { runPath } from '../../../../../lib/view-paths';
import { localTime } from '../../../../../lib/format/format';
import { RunList } from '../../../../runs';
import { LiveBridgeProvider } from '../../../../shell';
import { runSummary } from '../../../../../test/fixtures/fixtures';
import { TaskLayers } from './layers';

vi.mock('../../../../../lib/live', async () =>
  (await import('../../../../../test/environment/fake-socket')).fakeLive(),
);
vi.mock('../../../../../lib/endpoints/endpoints', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  listRuns: vi.fn(),
}));

const manyFiles = Array.from({ length: 16 }, (_, index) => `server/src/file-${index}.ts`);
const task = (id: string, extra: Partial<TaskEntry> = {}): TaskEntry => ({
  id,
  index: Number(id.slice(1)),
  title: `Title ${id}`,
  files: [`${id}.ts`],
  proof: `${id}.spec.ts passes`,
  depends: [],
  status: 'merged',
  run: { key: `run-1-${id}`, state: 'done', outcome: 'merged', currentStep: 'done', usd: 1.5, durationMs: 65000 },
  ...extra,
});
const tasks: TaskEntry[] = [
  task('t1', { files: manyFiles, proof: 'The `parse` call works' }),
  task('t2'),
  task('t3', {
    depends: ['t1'],
    status: 'running',
    run: { key: 'run-1-t3', state: 'working', currentStep: 'code-review', usd: 0.25, durationMs: 5000 },
  }),
  task('t4', { depends: ['t1', 't2'] }),
  task('t5', { status: 'blocked', run: undefined }),
  task('t6', { depends: ['t3'], status: 'waiting', waitsFor: ['Title t3'], run: undefined }),
  task('t7', { depends: ['t4'] }),
];

function renderRunList(runs: RunSummary[]): void {
  render(
    <RunList
      tops={nested(runs).tops}
      subtasks={nested(runs).children}
      backlog={null}
      planned={null}
      done={null}
      selected=""
      now={0}
      loaded
      error={null}
      onRetry={vi.fn()}
      onNew={vi.fn()}
      onOpen={vi.fn()}
      onRemove={vi.fn()}
    />,
    { wrapper: LiveBridgeProvider },
  );
}

describe('TaskLayers', () => {
  it('shows per task its id, state, step, dependencies, time, cost and a link to its run', () => {
    render(<TaskLayers now={0} tasks={tasks} onSkip={vi.fn()} />);

    const region = screen.getByRole('region', { name: 'Tasks' });
    for (let id = 1; id <= 7; id += 1) {
      expect(region).toHaveTextContent(`Title t${id}`);
    }
    const row = screen.getByText('Title t3').closest('li')!;
    expect(row).toHaveTextContent('t3');
    expect(row).toHaveTextContent('Working · code review');
    expect(row).toHaveTextContent('after t1');
    expect(within(row).getByText('t1')).toHaveStyle({ fontFamily: 'var(--font-mono)' });
    expect(row).toHaveTextContent('5s · $0.25');
    expect(screen.getByText('Title t1').closest('li')).toHaveTextContent('first');
    expect(within(region).getByRole('link', { name: 'Open run Title t3' })).toHaveAttribute(
      'href',
      runPath('run-1-t3'),
    );
    expect(within(region).queryByRole('link', { name: 'Open run Title t5' })).not.toBeInTheDocument();
  });

  it('shows the sentence of a subtask a server restart cut, and none for the others', () => {
    const at = '2026-01-01T10:00:00.000Z';
    const cut = task('t3', {
      status: 'running',
      run: {
        key: 'run-1-t3',
        state: 'working',
        currentStep: 'checks',
        usd: 0,
        durationMs: 0,
        interruption: { at, relaunched: true },
      },
    });
    render(<TaskLayers now={0} tasks={[cut, task('t4')]} onSkip={vi.fn()} />);

    const region = screen.getByRole('region', { name: 'Tasks' });
    expect(region).toHaveTextContent(
      `Interrupted at ${localTime(at)} by a server restart. The server starts this step again by itself. Nothing to do.`,
    );
    expect(region.textContent?.match(/Interrupted at/g)).toHaveLength(1);
  });

  it('lists every task in one order: needs a person, running, waiting, then merged and skipped', () => {
    render(<TaskLayers now={0} tasks={tasks} onSkip={vi.fn()} />);

    const titles = within(screen.getByRole('region', { name: 'Tasks' }))
      .getAllByText(/^Title t\d$/)
      .map((node) => node.textContent);
    expect(titles).toEqual(['Title t5', 'Title t3', 'Title t6', 'Title t1', 'Title t2', 'Title t4', 'Title t7']);
  });

  it("says how many tasks are merged, running and waiting, and the money in tasks against the epic's own", () => {
    render(
      <TaskLayers
        now={0}
        tasks={tasks}
        epic={{ usd: 9, durationMs: 1000, workedMs: 125000 }}
        ownUsd={2.75}
        onSkip={vi.fn()}
      />,
    );

    const region = screen.getByRole('region', { name: 'Tasks' });
    expect(region).toHaveTextContent('7 tasks4 merged · 1 running · 2 waiting');
    expect(region).toHaveTextContent("$6.25 in tasks, $2.75 the epic's own");
    expect(region).not.toHaveTextContent('skipped');
  });

  it('draws the bar with one part per state above zero, and counts skipped tasks', () => {
    const mixed = [
      task('t1'),
      task('t2', { status: 'skipped', run: undefined }),
      task('t3', { status: 'running' }),
      task('t4', { status: 'waiting', run: undefined }),
    ];
    render(<TaskLayers now={0} tasks={mixed} onSkip={vi.fn()} />);

    const bar = screen.getByRole('img', { name: /^Subtasks: / });
    expect(bar).toHaveAccessibleName('Subtasks: merged 1, running 1, skipped 1, waiting 1');
    expect(screen.getByRole('region', { name: 'Tasks' })).toHaveTextContent(
      '1 merged · 1 running · 1 waiting · 1 skipped',
    );
  });

  it('shows every task as a row with none folded, and no button that folds them', () => {
    const merged = ['a', 'b', 'c', 'd'].map((id, index) => ({ ...task(id), index }));
    render(
      <TaskLayers
        now={0}
        tasks={merged}
        epic={{ usd: 9, durationMs: 1000, workedMs: 125000 }}
        ownUsd={1.19}
        onSkip={vi.fn()}
      />,
    );

    const region = screen.getByRole('region', { name: 'Tasks' });
    expect(within(region).getAllByRole('listitem')).toHaveLength(4);
    expect(within(region).queryByRole('button', { name: /tasks/ })).toBeNull();
    expect(region).toHaveTextContent('4 tasks4 merged · 0 running · 0 waiting');
  });

  it('shows when the epic should be done on the tasks line', () => {
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const eta = { leftMs: 25 * 60_000, doneAt: new Date(now + 25 * 60_000).toISOString() };
    render(<TaskLayers now={now} tasks={tasks} eta={eta} onSkip={vi.fn()} />);

    expect(screen.getByRole('region', { name: 'Tasks' })).toHaveTextContent(`done about ${localTime(eta.doneAt)}`);
  });

  it('keeps files and proof closed until the row is opened', async () => {
    render(<TaskLayers now={0} tasks={tasks} onSkip={vi.fn()} />);

    expect(screen.queryByText('file-0.ts')).not.toBeInTheDocument();
    expect(screen.queryByText(/passes/)).not.toBeInTheDocument();

    const row = screen.getByText('Title t1').closest('li')!;
    await userEvent.setup({ delay: null }).click(within(row).getByRole('button', { name: 'Plan' }));

    expect(screen.getAllByText(/^file-\d+\.ts$/)).toHaveLength(16);
    expect(screen.getByText('parse').tagName).toBe('CODE');
  });

  it('lists a running, waiting and settled plan in one list, with the dependencies of each', () => {
    const run = (id: string, state: RunState, step: string, outcome?: 'merged' | 'skipped') => ({
      key: `run-1-${id}`,
      state,
      outcome,
      currentStep: step,
      usd: 1,
      durationMs: 3_600_000,
    });
    const settled = (id: string, status: SubtaskStatus) =>
      task(id, { status, run: run(id, 'done', 'done', status === 'merged' ? 'merged' : 'skipped') });
    const f54 = [
      ...['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map((id) => settled(id, 'merged')),
      settled('s1', 'skipped'),
      ...['r1', 'r2', 'r3'].map((id) => task(id, { status: 'running', run: run(id, 'working', 'implement') })),
      task('w1', { depends: ['m1', 'r1'], status: 'waiting', waitsFor: ['Title r1'], run: undefined }),
      task('w2', { depends: ['r2', 'r3'], status: 'waiting', waitsFor: ['Title r2', 'Title r3'], run: undefined }),
      task('w3', { depends: ['m2'], status: 'waiting', waitsFor: [], run: undefined }),
    ].map((item, index) => ({ ...item, index }));
    render(
      <TaskLayers
        now={0}
        tasks={f54}
        epic={{ usd: 20, durationMs: 1000, workedMs: 125000 }}
        ownUsd={5}
        onSkip={vi.fn()}
      />,
    );

    const region = screen.getByRole('region', { name: 'Tasks' });
    expect(region).toHaveTextContent('13 tasks6 merged · 3 running · 3 waiting · 1 skipped');
    expect(region).toHaveTextContent('after m1, r1');
    expect(region).toHaveTextContent('after r2, r3');
    expect(region).toHaveTextContent('waiting for a free slot');
    const titles = within(region)
      .getAllByText(/^Title [rwms]\d$/)
      .map((node) => node.textContent);
    expect(titles).toEqual(
      ['r1', 'r2', 'r3', 'w1', 'w2', 'w3', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 's1'].map((id) => `Title ${id}`),
    );
  });

  it('puts the worked time the server sends in the tooltip of the money in tasks', async () => {
    render(
      <TaskLayers
        now={0}
        tasks={tasks}
        epic={{ usd: 9, durationMs: 1000, workedMs: 125000 }}
        ownUsd={2.75}
        onSkip={vi.fn()}
      />,
    );

    await userEvent.setup({ delay: null }).hover(screen.getByText('$6.25'));

    expect(await screen.findByRole('tooltip')).toHaveTextContent('agents worked 2m 5s');
  });

  it('puts no worked time in the tooltip of the money in tasks before any subtask has worked', () => {
    render(
      <TaskLayers
        now={0}
        tasks={tasks}
        epic={{ usd: 9, durationMs: 1000, workedMs: 0 }}
        ownUsd={2.75}
        onSkip={vi.fn()}
      />,
    );

    const money = screen.getByText('$6.25').parentElement as HTMLElement;
    expect(money).toHaveTextContent("$6.25 in tasks, $2.75 the epic's own");
    expect(money).not.toHaveAttribute('aria-label', expect.stringContaining('agents worked'));
  });

  it('shows a running task and a task waiting for another with the working look of the run list', () => {
    const waiting = task('t6', { status: 'waiting', waitsFor: ['Title t3'], run: undefined });
    render(<TaskLayers now={0} tasks={[tasks[2], waiting]} onSkip={vi.fn()} />);

    const region = screen.getByRole('region', { name: 'Tasks' });
    const running = within(region).getByRole('img', { name: 'Working' });
    const pending = within(region).getByRole('img', { name: 'Waiting to start' });
    expect(running).toHaveStyle({ color: getComputedStyle(pending).color });
    expect(getComputedStyle(pending).color).not.toBe('');
  });

  it('says once what a waiting task waits for, not the note the split stored as well', () => {
    const waiting = task('t6', {
      status: 'waiting',
      waitsFor: [],
      note: 'waiting for a free slot: 3 of SUBTASKS_PARALLEL running',
      run: undefined,
    });
    render(<TaskLayers now={0} tasks={[waiting]} onSkip={vi.fn()} />);

    const region = screen.getByRole('region', { name: 'Tasks' });
    expect(region.textContent?.match(/waiting for/g)).toHaveLength(1);
    expect(region).not.toHaveTextContent('SUBTASKS_PARALLEL');
  });

  it('shows a relaunched interruption only in the state icon of a one-line row', () => {
    const interrupted = task('t3', {
      status: 'running',
      run: {
        key: 'run-1-t3',
        state: 'working',
        currentStep: 'implement',
        usd: 0.25,
        durationMs: 5000,
        interruption: { at: '2026-11-18T13:24:00Z', relaunched: true },
      },
    });
    render(<TaskLayers now={0} tasks={[interrupted]} onSkip={vi.fn()} />);

    const row = screen.getByText('Title t3').closest('li')!;
    expect(within(row).getByRole('img', { name: /Interrupted at/ })).toBeInTheDocument();
    // The icon's own title is the one place the sentence appears; no caption repeats it.
    expect(row.textContent?.match(/Interrupted at/g)).toHaveLength(1);
    expect(row).toHaveTextContent('Working · implement');
    expect(row).toHaveTextContent('5s · $0.25');
  });

  it('says in the caption that an interruption was not started again', () => {
    const interrupted = task('t3', {
      status: 'running',
      run: {
        key: 'run-1-t3',
        state: 'working',
        currentStep: 'implement',
        usd: 0.25,
        durationMs: 5000,
        interruption: { at: '2026-11-18T13:24:00Z', relaunched: false, cause: 'stop' },
      },
    });
    render(<TaskLayers now={0} tasks={[interrupted]} onSkip={vi.fn()} />);

    const sentence = screen.getByText(/Not started again/);
    expect(sentence).toBeInTheDocument();
    // On its own line, not in the row that holds the title.
    expect(sentence.parentElement).not.toBe(screen.getByText('Title t3').parentElement);
  });

  it('says once which tasks a task depends on, by id and without titles', () => {
    const waiting = task('t6', { depends: ['t3', 't1'], status: 'waiting', waitsFor: ['Title t3'], run: undefined });
    render(<TaskLayers now={0} tasks={[tasks[0], tasks[2], waiting]} onSkip={vi.fn()} />);

    const region = screen.getByRole('region', { name: 'Tasks' });
    expect(region.textContent?.match(/after t3/g)).toHaveLength(1);
    expect(region).not.toHaveTextContent('waiting for Title');
  });

  it('shows the reason of a blocked task on a second line with Skip task', () => {
    const blocked = task('t5', {
      status: 'blocked',
      run: {
        key: 'run-1-t5',
        state: 'failed',
        currentStep: 'implement',
        usd: 1,
        durationMs: 1000,
        stateReason: { code: 'GIT_AUTH', message: 'Push was refused' },
      },
    });
    render(<TaskLayers now={0} tasks={[blocked]} onSkip={vi.fn()} />);

    const row = screen.getByText('Title t5').closest('li')!;
    expect(within(row).getByText('Push was refused')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Skip task' })).toBeInTheDocument();
  });

  it('opens the plan from the chevron at the row end', async () => {
    render(<TaskLayers now={0} tasks={[task('t3', { status: 'running' })]} onSkip={vi.fn()} />);

    const chevron = screen.getByRole('button', { name: /^Plan|^Changes/ });
    expect(chevron).toHaveAttribute('aria-expanded', 'false');
    expect(chevron).toHaveTextContent('');
    expect(chevron.querySelector('[data-direction]')).toHaveAttribute('data-direction', 'right');
    await userEvent.setup({ delay: null }).click(chevron);

    expect(chevron).toHaveAttribute('aria-expanded', 'true');
    expect(chevron.querySelector('[data-direction]')).toHaveAttribute('data-direction', 'down');
  });

  it('skips a blocked task', async () => {
    const onSkip = vi.fn().mockResolvedValue(undefined);
    render(<TaskLayers now={0} tasks={tasks} onSkip={onSkip} />);
    const user = userEvent.setup({ delay: null });

    await user.click(screen.getByRole('button', { name: 'Skip task' }));
    expect(onSkip).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Skip task' }));

    expect(onSkip).toHaveBeenCalledWith('t5');
  });

  it('shows the merge queue, and hides it when empty', () => {
    const { rerender } = render(
      <TaskLayers now={0} tasks={tasks} mergeQueue={[{ id: 't3', title: 'Send it' }]} onSkip={vi.fn()} />,
    );

    expect(within(screen.getByRole('region', { name: 'Merge queue' })).getByText('Send it')).toBeInTheDocument();

    rerender(<TaskLayers now={0} tasks={tasks} onSkip={vi.fn()} />);

    expect(screen.queryByRole('region', { name: 'Merge queue' })).not.toBeInTheDocument();
  });

  it('gives the same task order in the run list and in the Tasks section', async () => {
    // The plan is A, B (needs A), C; the page keeps plan order inside a group however the tasks arrive.
    const parent = {
      ...runSummary(),
      key: 'e-1',
      name: 'Epic parent',
      title: 'Epic parent',
      taskCounts: { merged: 1, running: 2 },
    };
    const subtask = (
      id: string,
      index: number,
      status: SubtaskStatus,
      state: RunState,
      outcome: RunSummary['outcome'] = null,
    ) => ({
      ...runSummary(),
      outcome,
      key: `e-1-${id}`,
      name: `Task ${id}`,
      title: `Task ${id}`,
      parentKey: 'e-1',
      taskId: id,
      state,
      task: { index, status },
    });
    const merged = subtask('A', 0, 'merged', 'done', 'merged');
    const second = subtask('B', 1, 'running', 'working');
    const third = subtask('C', 2, 'running', 'working');
    const titles = () => screen.getAllByText(/^Task [ABC]$/).map((node) => node.textContent);
    renderRunList([parent, merged, second, third]);
    await userEvent
      .setup({ delay: null })
      .click(screen.getByRole('button', { name: 'Expand subtasks of Epic parent' }));
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: /^✓ 1 merged/ }));
    const inList = titles();
    cleanup();

    const planned = (run: typeof merged, depends: string[] = []) => ({
      id: run.taskId,
      index: run.task.index,
      title: run.name,
      files: [],
      proof: '',
      depends,
      status: run.task.status,
    });
    render(<TaskLayers now={0} tasks={[planned(third), planned(second, ['A']), planned(merged)]} onSkip={vi.fn()} />);

    expect(inList).toEqual(['Task B', 'Task C', 'Task A']);
    expect(titles()).toEqual(inList);
  });

  it('gives the same task order when a task waits for a person, and none to one that waits for a limit', () => {
    const parent = {
      ...runSummary(),
      key: 'e-1',
      name: 'Epic parent',
      title: 'Epic parent',
      taskCounts: { running: 3 },
      tasksNeedLook: true,
    };
    const subtask = (id: string, index: number, state: RunState, stateReason: RunSummary['stateReason'] = null) => ({
      ...runSummary(),
      key: `e-1-${id}`,
      name: `Task ${id}`,
      title: `Task ${id}`,
      parentKey: 'e-1',
      taskId: id,
      state,
      stateReason,
      task: { index, status: 'running' as SubtaskStatus },
    });
    const subtasks = [
      subtask('A', 0, 'working'),
      subtask('B', 1, 'waiting', { code: 'RUNTIME_LIMIT', message: 'Usage limit' }),
      subtask('C', 2, 'waiting', { code: 'NEEDS_ANSWERS', message: 'Questions are open' }),
    ];
    const titles = () => screen.getAllByText(/^Task [ABC]$/).map((node) => node.textContent);
    renderRunList([parent, ...subtasks]);
    const inList = titles();
    cleanup();

    const planned = subtasks.map((run) => ({
      id: run.taskId,
      index: run.task.index,
      title: run.name,
      files: [],
      proof: '',
      depends: [],
      status: run.task.status,
      run: {
        key: run.key,
        state: run.state,
        stateReason: run.stateReason,
        currentStep: 'implement',
        usd: 0,
        durationMs: 0,
      },
    }));
    render(<TaskLayers now={0} tasks={planned} onSkip={vi.fn()} />);

    expect(inList).toEqual(['Task C', 'Task A', 'Task B']);
    expect(titles()).toEqual(inList);
  });

  it('marks the tasks the latest plan change added or changed', () => {
    const revision = {
      version: 2,
      reason: 'You asked for more',
      summary: 'Two tasks',
      added: ['Title t2'],
      changed: ['Title t3'],
      dropped: [],
      at: '2026-11-15T07:11:43.444Z',
    };
    render(
      <TaskLayers
        now={0}
        tasks={[
          task('t1', { status: 'blocked' }),
          task('t2', { status: 'blocked' }),
          task('t3', { status: 'blocked' }),
        ]}
        revision={revision}
        onSkip={vi.fn()}
      />,
    );

    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).not.toHaveTextContent('in this plan');
    expect(rows[1]).toHaveTextContent('New in this plan');
    expect(rows[2]).toHaveTextContent('Changed in this plan');
  });

  it('shows the time left of a running and a waiting task and none for a merged one', async () => {
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const eta = (minutes: number) => ({
      leftMs: minutes * 60_000,
      doneAt: new Date(now + minutes * 60_000).toISOString(),
    });
    const running = task('t3', { status: 'running', eta: eta(25) });
    const waiting = task('t6', { status: 'waiting', waitsFor: [], run: undefined, eta: eta(45) });
    const merged = task('t2', { eta: eta(10) });
    render(<TaskLayers tasks={[merged, running, waiting]} now={now} onSkip={vi.fn()} />);

    const rows = screen.getAllByRole('listitem');
    const rowOf = (title: string) => rows.find((row) => row.textContent?.includes(title))!;
    expect(rowOf('Title t3')).toHaveTextContent('~25m left');
    expect(rowOf('Title t6')).toHaveTextContent('~45m left');
    expect(rowOf('Title t2')).not.toHaveTextContent('left');
  });
});
