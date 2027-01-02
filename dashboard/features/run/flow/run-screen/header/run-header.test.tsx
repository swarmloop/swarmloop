import { cleanup, render as renderPlain, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { RUN_STATES } from '@contract/states/run-state';
import type { StateReason } from '@contract/states/run-state';
import { flowView, READY_TO_MERGE, runSummary } from '../../../../../test/fixtures/fixtures';
import { mediaWidth } from '../../../../../test/environment/viewport';
import { passFailure } from '../../../../../test/fixtures/pass-failure';
import { runWord } from '../../../../../components/ui/run-word';
import { RunHeader } from './run-header';

const NOT_STARTED: StateReason = { code: 'NOT_STARTED', message: 'It has not started.' };

function render(ui: ReactElement): ReturnType<typeof renderPlain> {
  return renderPlain(ui);
}

function headerProps(status = 'done', overrides: Partial<ComponentProps<typeof RunHeader>> = {}) {
  return {
    flow: flowView({ status }),
    openMs: 0,
    now: 0,
    onRebase: vi.fn().mockResolvedValue(undefined),
    onStop: vi.fn(),
    onOpenRequirements: vi.fn(),
    ...overrides,
  };
}

function header(status: string, overrides: Partial<ComponentProps<typeof RunHeader>> = {}) {
  const props = headerProps(status, overrides);
  render(<RunHeader {...props} />);
  return props;
}

describe('RunHeader', () => {
  it.each(['failed', 'done', 'waiting'])('offers Rebase when the run is %s', async (status) => {
    const user = userEvent.setup({ delay: null });
    const props = header(status);

    await user.click(screen.getByRole('button', { name: 'Rebase' }));
    expect(props.onRebase).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rebase' }));

    expect(props.onRebase).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
  });

  it('shows Ready to merge, Merged with who and when, or Closed on a done run', () => {
    const { unmount } = render(
      <RunHeader
        {...headerProps()}
        flow={flowView({ status: 'done', state: 'waiting', stateReason: READY_TO_MERGE })}
      />,
    );
    expect(screen.getByRole('img', { name: /^Ready to merge/ })).toBeInTheDocument();
    unmount();
    const merge = {
      merged: {
        'acme/demo': {
          sha: 'abcdef123',
          by: 'ada',
          at: '2026-05-01T10:00:00.000Z',
          url: 'https://github.com/acme/demo/commit/abcdef123',
        },
      },
    };
    const merged = render(
      <RunHeader {...headerProps()} flow={flowView({ status: 'done', state: 'done', outcome: 'merged', merge })} />,
    );
    expect(screen.getByLabelText(/Merged: Merged by ada/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'abcdef1' })).toHaveAttribute(
      'href',
      'https://github.com/acme/demo/commit/abcdef123',
    );
    merged.unmount();
    const closed = { closed: { repo: 'acme/demo', by: null, at: '2026-05-02T08:00:00.000Z' } };
    render(
      <RunHeader
        {...headerProps()}
        flow={flowView({ status: 'done', state: 'done', outcome: 'closed', merge: closed })}
      />,
    );
    expect(screen.getByRole('img', { name: /^Closed/ })).toBeInTheDocument();
  });

  it('shows Queued to merge into the epic, not Ready to merge, on a done subtask page', () => {
    header('done', {
      flow: flowView({
        status: 'done',
        state: 'waiting',
        stateReason: READY_TO_MERGE,
        parentKey: 'run-0',
        mergeWait: 'waiting for a rebase',
      }),
    });

    expect(screen.getByLabelText('Queued to merge into the epic: waiting for a rebase')).toBeInTheDocument();
    expect(screen.queryByText('Ready to merge')).not.toBeInTheDocument();
  });

  it('draws the icon of the list before the title, beside its button and not inside it', () => {
    header('waiting', { flow: flowView({ status: 'waiting', state: 'waiting', stateReason: READY_TO_MERGE }) });
    const icon = screen.getByRole('img', { name: /Ready to merge/ });
    const title = screen.getByRole('heading', { level: 5 });
    expect(icon).toHaveStyle({ fontSize: '20px' });
    expect(icon.closest('button')).toBeNull();
    expect(icon.parentElement).toBe(title.closest('button')?.parentElement);
    expect(icon.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();

    header('running', { flow: flowView({ status: 'running', state: 'working', stateReason: null }) });
    expect(screen.getByLabelText('Working')).toBeInTheDocument();
  });

  it('writes no state word and no step with its attempt under the title', () => {
    header('running', {
      flow: flowView({
        currentStep: 'implement',
        phases: [
          { phase: 'implementation', steps: [{ name: 'implement', status: 'running', current: true, attempts: 6 }] },
        ],
      }),
    });

    expect(screen.queryByText(/attempt 6/)).not.toBeInTheDocument();
    expect(screen.queryByText('Working', { selector: 'p' })).not.toBeInTheDocument();
  });

  const reasons: (StateReason | null)[] = [
    null,
    {
      code: 'RUNTIME_LIMIT',
      message: 'limit',
      limit: { runtime: 'claude', resetsAt: '2026-11-08T21:50:00.000Z', resumesAt: '2026-11-08T21:51:00.000Z' },
    },
    { code: 'HOST_UNAVAILABLE', message: 'host', retryAt: '2026-11-08T21:50:00.000Z' },
    { code: 'AGENT_PLACE', message: 'place' },
    { code: 'CHECK_FAILED', message: 'checks' },
    { code: 'SUBTASKS_RUNNING', message: 'subtasks' },
    { code: 'SUBTASK_WAITING', message: 'a subtask waits' },
  ];
  it.each(RUN_STATES.flatMap((state) => reasons.map((reason) => [state, reason] as const)))(
    'shows the same state word as the list for %s with %j and never the bare word waiting',
    (state, reason) => {
      const flow = flowView({ state, stateReason: reason });
      render(<RunHeader {...headerProps('running', { flow })} />);

      const word = runWord({ ...runSummary(), state, stateReason: reason }).word;
      const { tip } = runWord({ ...runSummary(), state, stateReason: reason });
      expect(screen.getByRole('img', { name: tip ? `${word}: ${tip}` : word })).toBeInTheDocument();
      expect(screen.queryByText(/^waiting$/i)).not.toBeInTheDocument();
    },
  );

  it('links to the merge request of each repository with its state, and shows no link without one', () => {
    const mergeRequests = [
      { repo: 'acme/app', url: 'https://github.com/acme/app/pull/7', state: 'open' as const },
      { repo: 'acme/lib', url: 'https://gitlab.com/acme/lib/-/merge_requests/3', state: 'merged' as const },
    ];
    const { unmount } = render(<RunHeader {...headerProps('running', { flow: flowView({ mergeRequests }) })} />);
    const github = screen.getByRole('link', { name: 'acme/app · open' });
    expect(github).toHaveAttribute('href', 'https://github.com/acme/app/pull/7');
    expect(github).toHaveAttribute('rel', 'noreferrer');
    expect(screen.getByRole('link', { name: 'acme/lib · merged' })).toHaveAttribute(
      'href',
      'https://gitlab.com/acme/lib/-/merge_requests/3',
    );
    unmount();
    header('running');
    expect(screen.queryByRole('link', { name: /·/ })).not.toBeInTheDocument();
  });

  describe('a relaunch after a rebase', () => {
    const relaunch = (open: boolean, reason = 'Rebased onto the epic after input merged') => ({
      at: '2026-11-22T02:13:57.000Z',
      reason,
      phases: ['checks', 'ci'],
      steps: ['checks', 'commit', 'merge-request', 'pipeline'],
      open,
    });

    it('says why and which phases run again while the latest relaunch is open', () => {
      render(<RunHeader {...headerProps()} flow={flowView({ relaunches: [relaunch(false), relaunch(true)] })} />);
      expect(
        screen.getByText('Rebased onto the epic after input merged · checks and CI run again'),
      ).toBeInTheDocument();
    });

    it('reads the reason of a run rebased onto main the same way', () => {
      render(<RunHeader {...headerProps()} flow={flowView({ relaunches: [relaunch(true, 'Rebased onto main')] })} />);
      expect(screen.getByText('Rebased onto main · checks and CI run again')).toBeInTheDocument();
    });

    it('says nothing once the relaunch is not open, or when there is none', () => {
      const { unmount } = render(<RunHeader {...headerProps()} flow={flowView({ relaunches: [relaunch(false)] })} />);
      expect(screen.queryByText(/run again/)).not.toBeInTheDocument();
      unmount();
      render(<RunHeader {...headerProps()} flow={flowView()} />);
      expect(screen.queryByText(/run again/)).not.toBeInTheDocument();
    });
  });

  it('opens the requirements step from the title', async () => {
    const user = userEvent.setup({ delay: null });
    const props = header('running', { flow: flowView({ title: 'Fix the login' }) });

    await user.click(screen.getByRole('button', { name: 'Fix the login' }));

    expect(props.onOpenRequirements).toHaveBeenCalledOnce();
  });

  it('shows time, cost and tokens with no percent and no memory value, and no row of metrics', () => {
    const flow = flowView({ metrics: { ...flowView().metrics, cpuPeak: 679, memPeak: 4107.3 * 1024 * 1024 } });
    const { container } = render(<RunHeader {...headerProps('running', { flow })} />);

    expect(container).not.toHaveTextContent('%');
    expect(container).not.toHaveTextContent(/MB|cpu|mem/);
    expect(container).toHaveTextContent('0 tokens');
    expect(screen.queryByTestId('ScheduleIcon')).not.toBeInTheDocument();
    expect(screen.queryByTestId('PaidIcon')).not.toBeInTheDocument();
  });

  it('shows an epic with the time and the money of the whole epic, whose tooltips say what they add up', async () => {
    const user = userEvent.setup({ delay: null });
    const tasks = Array.from({ length: 12 }, (_, index) => ({
      id: `t${index}`,
      index,
      title: `Task ${index}`,
      files: [],
      proof: 'passes',
      depends: [],
      status: 'merged' as const,
    }));
    const base = flowView();
    const flow = flowView({
      tasks,
      epic: { usd: 33.52, durationMs: 4 * 3600000 + 47 * 60000, workedMs: 3 * 3600000 },
      metrics: { ...base.metrics, usd: 11.12 },
    });
    const { container } = render(<RunHeader {...headerProps('running', { flow })} />);

    expect(container).toHaveTextContent('$33.52');
    expect(container).toHaveTextContent('4 h 47 min');
    expect(container).not.toHaveTextContent(/total|this run/);
    await user.hover(screen.getByText('$33.52'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('epic $11.12 + 12 tasks $22.40');
    await user.hover(screen.getByText('4 h 47 min'));
    expect(await screen.findByText('since the epic started')).toBeInTheDocument();
  });

  it('says when the workspace was removed and stays quiet otherwise', () => {
    header('done', { flow: flowView({ status: 'done', workspace: 'removed' }) });

    expect(screen.getByText('workspace removed')).toBeInTheDocument();
  });

  it('says the last pass failed only for a run that has a failure', () => {
    const { unmount } = render(
      <RunHeader
        {...headerProps()}
        flow={flowView({
          status: 'waiting',
          lastPassFailure: passFailure(),
        })}
      />,
    );
    expect(screen.getByText(/Last pass failed since/)).toHaveTextContent('implement failed: boom');
    unmount();
    header('waiting');
    expect(screen.queryByText(/Last pass failed/)).not.toBeInTheDocument();
  });

  it('does not mention the workspace of a run that still has it', () => {
    header('done');

    expect(screen.queryByText('workspace removed')).not.toBeInTheDocument();
  });

  it('offers Stop only while the run is running', async () => {
    const user = userEvent.setup({ delay: null });
    const props = header('running');

    expect(screen.queryByRole('button', { name: 'Rebase' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop' }));

    expect(props.onStop).toHaveBeenCalledWith(expect.objectContaining({ type: 'click' }));
  });

  it('hides Stop once the run has failed', () => {
    header('failed');

    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
  });

  it('has no Brief button, no All history link and no row of metrics', () => {
    header('running');

    expect(screen.queryByRole('button', { name: 'Brief' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'All history' })).not.toBeInTheDocument();
    expect(screen.queryByText(/ tok$/)).not.toBeInTheDocument();
  });

  it('cuts a very long title with an ellipsis and keeps the full text in a tooltip', async () => {
    const user = userEvent.setup({ delay: null });
    const name = 'long title '.repeat(30).slice(0, 300);
    header('done', { flow: flowView({ status: 'done', title: name }) });

    const title = screen.getByRole('heading', { name });
    expect(title).toHaveStyle({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
    expect(title.closest('button')).toHaveStyle({ minWidth: '0', maxWidth: '100%' });
    await user.hover(title);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(name);
  });

  it('shows the time left in the card with the time it ends and a rough-estimate tooltip', async () => {
    const user = userEvent.setup({ delay: null });
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const doneAt = new Date(now + 25 * 60_000).toISOString();
    header('running', { now, flow: flowView({ status: 'running', eta: { leftMs: 25 * 60_000, doneAt } }) });

    const text = screen.getByText('~25 min');
    expect(screen.getByText('Left')).toBeInTheDocument();
    expect(screen.getByText(/^done about \d\d:\d\d$/)).toBeInTheDocument();
    await user.hover(text);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('rough estimate');
  });

  it('reads waits for you when the run waits for a person', () => {
    header('running', {
      now: Date.now(),
      flow: flowView({ status: 'running', eta: { leftMs: null, doneAt: null, why: 'person' } }),
    });

    expect(screen.getByText('waits for you')).toBeInTheDocument();
  });

  it('shows the backlog label as a link to the backlog, and none without a backlog', () => {
    const { unmount } = render(
      <RunHeader {...headerProps()} flow={flowView({ backlog: { name: 'swarmloop', milestone: 3 } })} />,
    );
    const link = screen.getByRole('link', { name: 'Open backlog swarmloop' });
    expect(link).toHaveTextContent('swarmloop · M3');
    expect(link).toHaveAttribute('href', '/backlogs/swarmloop');
    unmount();

    render(<RunHeader {...headerProps()} flow={flowView()} />);
    expect(screen.queryByRole('link', { name: /Open backlog/ })).not.toBeInTheDocument();
  });
});

describe('RunHeader line of chips and figures', () => {
  it("starts a part's line with the link to its epic, before the repository and the key", () => {
    header('running', { flow: flowView({ key: 'run-9', parentKey: 'epic-1', projects: ['web'] }) });

    const epic = screen.getByRole('link', { name: 'Epic · epic-1' });
    expect(epic).toHaveAttribute('href', '/runs/epic-1');
    const repo = screen.getByText('web', { selector: '.MuiChip-label' });
    const key = screen.getByText('run-9');
    expect(epic.compareDocumentPosition(repo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(epic.compareDocumentPosition(key) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('puts backlog and milestone, what the task fixes, repositories, key and links in one line', () => {
    const flow = flowView({
      key: 'run-9',
      status: 'running',
      backlog: { name: 'swarmloop', milestone: 6, task: 'main-red', fixesMain: 'web' },
      projects: ['web', 'api'],
      workspace: 'removed',
      mergeRequests: [{ repo: 'web', url: 'https://host/web/pull/1', state: 'open' }],
    });
    header('running', { flow });

    expect(screen.getByRole('link', { name: 'Open backlog swarmloop' })).toHaveTextContent('swarmloop · M6');
    expect(screen.getByText('fixes the red main')).toBeInTheDocument();
    expect(screen.getByText('web', { selector: '.MuiChip-label' })).toBeInTheDocument();
    expect(screen.getByText('api', { selector: '.MuiChip-label' })).toBeInTheDocument();
    expect(screen.getByText('run-9')).toHaveStyle({ fontFamily: 'var(--font-mono)' });
    expect(screen.getByText('workspace removed')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'web · open' })).toBeInTheDocument();
  });

  it('says nothing about fixing main for a task that does not', () => {
    header('running', { flow: flowView({ backlog: { name: 'swarmloop', milestone: 6, task: 'x' } }) });

    expect(screen.queryByText('fixes the red main')).not.toBeInTheDocument();
  });

  it('draws nothing between the title row and the figures when no note has anything to say', () => {
    header('running');

    const title = screen.getByRole('heading', { level: 5 }).closest('button')?.parentElement?.parentElement;
    expect(title?.nextElementSibling).toBe(screen.getByLabelText('Figures of the run'));
  });

  it('stands the pass failure, the chips and the open relaunch one header gap apart, each its own child', () => {
    const relaunch = {
      at: '2026-11-22T02:13:57.000Z',
      reason: 'Rebased onto main',
      phases: ['checks'],
      steps: ['checks'],
      open: true,
    };
    header('running', {
      flow: flowView({
        lastPassFailure: passFailure(),
        dependsOn: [{ key: 'run-3', slug: 'f95', merged: false }],
        relaunches: [relaunch],
      }),
    });

    const column = screen.getByLabelText('Figures of the run').parentElement as HTMLElement;
    const chips = screen.getByText('Depends on').parentElement?.parentElement as HTMLElement;
    const note = screen.getByText(/Rebased onto main/);
    expect(column).toHaveStyle({ gap: '16px' });
    expect(chips.parentElement).toBe(column);
    expect(note.parentElement).toBe(column);
    const children = [...column.children];
    expect(children.indexOf(chips)).toBeLessThan(children.indexOf(note));
    expect(children.indexOf(note)).toBe(children.indexOf(screen.getByLabelText('Figures of the run')) - 1);
  });

  it('shows the five figures in one card', () => {
    header('running');

    const card = screen.getByLabelText('Figures of the run');
    for (const caption of ['Time', 'Cost', 'Returns', 'Started']) {
      expect(within(card).getByText(caption)).toBeInTheDocument();
    }
  });
});

describe('RunHeader dependencies', () => {
  it('shows a planned run as waiting to start, with the runs it waits for as chips', () => {
    const merged = { key: 'run-2', slug: 'f90', merged: true };
    const open = { key: 'run-3', slug: 'f95', merged: false };
    header('waiting', {
      flow: flowView({
        state: 'waiting',
        stateReason: NOT_STARTED,
        actions: [],
        brief: { planned: true },
        dependsOn: [merged, open],
        neededBy: [{ key: 'run-4', slug: 'f121', merged: false }],
      }),
    });

    expect(screen.getByRole('img', { name: 'Waiting to start' })).toBeInTheDocument();
    expect(screen.queryByText(/after/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'f95' })).toHaveAttribute('href', '/runs/run-3');
    expect(screen.getByText('Depends on')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'f90' })).toHaveAttribute('href', '/runs/run-2');
    expect(screen.getByRole('link', { name: 'f90' })).toHaveStyle({ opacity: '0.6' });
    expect(screen.getByRole('link', { name: 'f121' })).toHaveAttribute('href', '/runs/run-4');
    expect(screen.getByText('Needed by')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rebase' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
  });

  it('labels a planned run Waiting to start when every dependency is merged, and shows no chips without any', () => {
    header('waiting', {
      flow: flowView({
        state: 'waiting',
        stateReason: NOT_STARTED,
        brief: { planned: true },
        dependsOn: [{ key: 'run-2', slug: 'f90', merged: true }],
      }),
    });
    expect(screen.queryByText(/after/)).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Waiting to start' })).toBeInTheDocument();
    cleanup();
    header('running');
    expect(screen.queryByText('Depends on')).not.toBeInTheDocument();
    expect(screen.queryByText('Needed by')).not.toBeInTheDocument();
  });
});

function expectDependencySpace(): void {
  const depends = screen.getByText('Depends on').parentElement as HTMLElement;
  const chips = depends.parentElement as HTMLElement;
  expect(chips.parentElement).toHaveStyle({ gap: '16px' });
  expect(chips).not.toHaveStyle({ marginTop: '16px' });
  expect(chips).toHaveStyle({ columnGap: '16px', rowGap: '8px' });
  expect(depends).toHaveStyle({ gap: '8px' });
}

function headerWithDependencies(): void {
  header('waiting', {
    flow: flowView({
      state: 'waiting',
      stateReason: NOT_STARTED,
      actions: [],
      brief: { planned: true },
      dependsOn: [{ key: 'run-3', slug: 'f95', merged: false }],
      neededBy: [{ key: 'run-4', slug: 'f121', merged: false }],
    }),
  });
}

describe('RunHeader at 375 px', () => {
  mediaWidth(375);

  it('keeps 16 px between the rows and the chips, 8 px between two chips and two lines', () => {
    headerWithDependencies();

    expectDependencySpace();
  });

  it('draws no empty actions box under the title of a run without Rebase or Stop', () => {
    header('waiting', { flow: flowView({ state: 'waiting', stateReason: NOT_STARTED, actions: [] }) });

    const titleRow = screen.getByRole('heading', { level: 5 }).closest('button')?.parentElement?.parentElement;
    expect(titleRow?.children).toHaveLength(1);
  });

  it('stacks the title and its buttons, and keeps the chips whole', () => {
    header('done', { flow: flowView({ status: 'done', workspace: 'removed', projects: ['acme/demo'] }) });

    const title = screen.getByRole('heading', { level: 5 });
    expect(title.closest('button')?.parentElement?.parentElement).toHaveStyle({ flexDirection: 'column' });
    const chip = screen.getByText('workspace removed');
    expect(chip).toHaveStyle({ overflow: 'visible', textOverflow: 'clip' });
    expect(chip.parentElement).toHaveStyle({ flexShrink: '0' });
  });
});

describe('RunHeader at 1280 px', () => {
  mediaWidth(1280);

  it('keeps 16 px between the rows and the chips, 8 px between two chips and two lines', () => {
    headerWithDependencies();

    expectDependencySpace();
  });

  it('keeps the title and the buttons in a row', () => {
    header('done');

    const title = screen.getByRole('heading', { level: 5 });
    expect(title.closest('button')?.parentElement?.parentElement).toHaveStyle({ flexDirection: 'row' });
  });
});
