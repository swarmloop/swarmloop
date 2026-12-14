import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ComponentProps, type ReactNode, useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveBridgeProvider, useLiveActions } from '../../../shell';
import { receive } from '../../../../test/environment/fake-socket';
import { QueryWrapper } from '../../../../test/render/query-wrapper';
import {
  getRunFiles,
  getRunLogPage,
  getRunTranscript,
  getStep,
  getStepEvents,
} from '../../../../lib/endpoints/endpoints';
import type { CheckCommandView } from '@contract/api';
import { stepView, transcriptMessage, transcriptPage, visitView } from '../../../../test/fixtures/fixtures';
import { commandEvents, stepEvent } from '../../../../test/fixtures/step-events';
import { statusColor } from '../../../../lib/appearance/theme';
import { localTime } from '../../../../lib/format/format';
import { restartWaitSentence, NO_SAMPLES_AFTER_RESTART } from '@contract/states/restart-wait';
import { LOG_CHUNK } from '../../history/paged-log';
import { StepDetail } from './index';

const input = stepEvent(1, {
  kind: 'input.received',
  name: 'pipelineRef',
  inputKind: 'pipeline_ref',
  documentId: 'absent',
  summary: 'absent',
});

vi.mock('../../../../lib/endpoints/endpoints', () => ({
  getRunFiles: vi.fn(),
  getStep: vi.fn(),
  getStepEvents: vi.fn(),
  getRunLog: vi.fn(),
  getRunLogPage: vi.fn(),
  getRunTranscript: vi.fn(),
}));
vi.mock('../../../../lib/live', async () => (await import('../../../../test/environment/fake-socket')).fakeLive());

function detail(overrides: Partial<ComponentProps<typeof StepDetail>> = {}) {
  render(
    <StepDetail
      runKey="run-1"
      step="implement"
      live={false}
      revision="2026-01-01T00:00:00.000Z"
      visitMark="1:running"
      now={0}
      attempts={0}
      {...overrides}
    />,
    { wrapper: Wrapper },
  );
}

function Watch() {
  const { watchRun } = useLiveActions();
  useEffect(() => watchRun('run-1'), [watchRun]);
  return null;
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>
        <Watch />
        {children}
      </LiveBridgeProvider>
    </QueryWrapper>
  );
}

beforeEach(() => {
  vi.mocked(getStepEvents).mockResolvedValue({ events: [], next: null });
  vi.mocked(getStep).mockResolvedValue(stepView());
  vi.mocked(getRunFiles).mockResolvedValue({ images: [], attachments: [], checkFiles: [] });
});

describe('StepDetail', () => {
  it('says in plain words why the step sent work back', async () => {
    detail({ step: 'checks', returnWords: 'Checks sent it back: dashboard tests' });

    expect(await screen.findByText('Checks sent it back: dashboard tests')).toBeInTheDocument();
  });

  it('keeps the interruption sentence beside the words of a return', async () => {
    const at = '2026-01-01T10:00:00.000Z';
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        visits: [
          visitView({ id: 1, attempt: 1, status: 'failed', attemptId: 'a', interruption: { at, relaunched: true } }),
        ],
      }),
    );
    detail({ step: 'checks', returnWords: 'Checks sent it back: lint' });

    expect(await screen.findByText('Checks sent it back: lint')).toBeInTheDocument();
    expect(await screen.findByText(/Interrupted at .* by a server restart/)).toBeInTheDocument();
  });

  it('keeps the restart wait sentence beside the words of a return', async () => {
    const restartedAt = '2026-01-01T10:00:00.000Z';
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ status: 'running', samples: [] })] }));
    detail({ step: 'checks', runStatus: 'running', restartedAt, returnWords: 'Checks sent it back: lint' });

    expect(await screen.findByText(restartWaitSentence(restartedAt, localTime))).toBeInTheDocument();
    expect(screen.getByText('Checks sent it back: lint')).toBeInTheDocument();
  });

  it('reads a relaunched step as not started and keeps its old visit as an earlier attempt', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ id: 1, attempt: 1, status: 'done' })] }));
    detail({ boardStatus: 'idle', attempts: 1 });

    expect(await screen.findByText('Not started')).toBeInTheDocument();
    expect(screen.queryByText('done')).toBeNull();
    expect(screen.getByRole('button', { name: /1/ })).toBeInTheDocument();
  });

  it('reads a relaunched checks step with commands as not started, not as its counts', async () => {
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        step: 'checks',
        commands: [
          {
            attempt: 'a',
            index: 0,
            repo: 'r',
            command: 'lint',
            name: 'lint',
            status: 'passed',
            startedAt: null,
            endedAt: null,
            exitCode: 0,
          },
        ],
        visits: [visitView({ id: 1, attempt: 1, status: 'done' })],
      }),
    );
    detail({ step: 'checks', boardStatus: 'idle', attempts: 1 });

    expect(await screen.findByText('Not started')).toBeInTheDocument();
    expect(screen.queryByText('done')).toBeNull();
  });

  it('shows the status of its visit when the board does not say idle', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ id: 1, attempt: 1, status: 'done' })] }));
    detail({ boardStatus: 'done', attempts: 1 });

    expect(await screen.findByText('done')).toBeInTheDocument();
    expect(screen.queryByText('Not started')).toBeNull();
  });

  it('says nothing about a return for a step that sent none', async () => {
    detail();

    await screen.findByText('This step started no container.');
    expect(screen.queryByText(/sent it back/)).toBeNull();
  });

  it('shows a cut attempt as interrupted in the neutral color with its sentence', async () => {
    const at = '2026-01-01T10:00:00.000Z';
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        visits: [
          visitView({
            id: 1,
            attempt: 1,
            status: 'failed',
            killReason: 'process died',
            attemptId: 'att-1',
            interruption: { at, relaunched: true },
          }),
          visitView({ id: 2, attempt: 2, status: 'running' }),
        ],
      }),
    );
    detail({ runStatus: 'running' });

    const button = await screen.findByRole('button', { name: '1' });
    expect(button).toHaveStyle({ color: statusColor('interrupted') });
    expect(button).not.toHaveStyle({ color: statusColor('failed') });
    await userEvent.click(button);

    expect(
      await screen.findByText(
        `Interrupted at ${localTime(at)} by a server restart. The server starts this step again by itself. Nothing to do.`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/"relaunched"/)).not.toBeInTheDocument();
  });

  it('says the restart wait in place of running when the server restarted under a live agent', async () => {
    const restartedAt = '2026-01-01T10:00:00.000Z';
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ status: 'running', samples: [] })] }));
    detail({ runStatus: 'running', restartedAt });

    expect(await screen.findByText(restartWaitSentence(restartedAt, localTime))).toBeInTheDocument();
    expect(screen.getByText('waiting')).toBeInTheDocument();
    expect(screen.queryByText('running')).toBeNull();
    expect(screen.getByText(NO_SAMPLES_AFTER_RESTART)).toBeInTheDocument();
  });

  it('keeps the plain running label with no restart wait', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ status: 'running' })] }));
    detail({ runStatus: 'running' });

    expect(await screen.findByText('running')).toBeInTheDocument();
    expect(screen.queryByText(/The server restarted at/)).toBeNull();
  });

  it('shows the step label once the step loads', async () => {
    detail();

    expect(await screen.findByText('implement')).toBeInTheDocument();
  });

  it('shows the load error text', async () => {
    vi.mocked(getStep).mockRejectedValue(new Error('step is gone'));

    detail();

    expect(await screen.findByText('step is gone')).toBeInTheDocument();
  });

  it('shows a skeleton and no empty text while the step loads', async () => {
    vi.mocked(getStep).mockReturnValue(new Promise(() => undefined));

    detail();

    expect(await screen.findByLabelText('Loading the step')).toBeInTheDocument();
    expect(screen.queryByText('This step has not run.')).toBeNull();
  });

  it('offers Retry after an error and loads the step again', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getStep).mockRejectedValueOnce(new Error('step is gone'));

    detail();

    expect(await screen.findByText('step is gone')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('implement')).toBeInTheDocument();
    expect(screen.queryByText('step is gone')).toBeNull();
  });

  it('calls onReplay from Run again', async () => {
    const user = userEvent.setup({ delay: null });
    const onReplay = vi.fn();
    detail({ onReplay });

    await user.click(await screen.findByRole('button', { name: 'Run again' }));

    expect(onReplay).toHaveBeenCalledTimes(1);
  });

  it('shows Resume only when onResume is passed', async () => {
    const user = userEvent.setup({ delay: null });
    const onResume = vi.fn();
    detail({ onResume });

    await user.click(await screen.findByRole('button', { name: 'Resume' }));

    expect(onResume).toHaveBeenCalledWith(expect.objectContaining({ type: 'click' }));
  });

  it('shows a failed server step with one filled action, tooltips, no agent numbers and a plain divider', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        descriptor: { name: 'pipeline', kind: 'server' },
        eventsCursor: 5,
        visits: [visitView({ status: 'failed', usd: 2, tokensIn: 5, tokensOut: 6, cpuPeak: 70 })],
      }),
    );
    vi.mocked(getStepEvents).mockResolvedValue({
      events: [
        input,
        ...commandEvents(2, 's', { executable: 'make', exitCode: 2, actor: 'server' }),
        stepEvent(9, { kind: 'attempt.finished', route: 'return', summary: 'HTTP 503' }),
      ],
      next: null,
    });
    detail({
      step: 'pipeline',
      runStatus: 'failed',
      onReplay: vi.fn(),
      onResume: vi.fn(),
      resumeTip: 'Starts the CI pipeline again',
    });

    const resume = await screen.findByRole('button', { name: 'Resume' });
    const again = screen.getByRole('button', { name: /^(Retry|Run again)$/ });
    expect(resume).toHaveClass('MuiButton-contained');
    expect(again).toHaveClass('MuiButton-outlined');
    expect(document.querySelectorAll('.MuiButton-contained')).toHaveLength(1);
    await user.hover(resume);
    expect(await screen.findByText('Starts the CI pipeline again')).toBeInTheDocument();
    await user.hover(again);
    expect(await screen.findByText('Starts this step again from the beginning')).toBeInTheDocument();

    expect(screen.queryByText(/\$/)).toBeNull();
    expect(screen.queryByText(/ in$| out$/)).toBeNull();
    expect(screen.queryByText(/cpu/i)).toBeNull();
    expect(screen.queryByText(/pipelineRef/)).toBeNull();
    expect(screen.getByRole('link', { name: '1 problem' })).toHaveStyle({ color: 'rgb(211, 47, 47)' });
    const divider = screen.getByRole('separator');
    expect(divider).not.toHaveStyle({ borderRadius: '999px' });
    expect(divider.children[0]).not.toHaveStyle({ borderStyle: 'solid' });
  });

  it('hides Resume without onResume', async () => {
    detail();

    await screen.findByText('implement');
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
  });

  it('shows recorded events as the transcript, with the error in place and linked from the header', async () => {
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        eventsCursor: 3,
        visits: [
          visitView({
            documents: [
              { kind: 'error', attempt: 1, body: 'boom from the document', createdAt: '2026-01-01T00:00:00.000Z' },
            ],
            exchanges: [{ id: 4, model: 'claude-opus', durationMs: 2500 }],
          }),
        ],
      }),
    );
    vi.mocked(getStepEvents).mockResolvedValue({
      events: commandEvents(1, 's', { executable: 'make', exitCode: 2, actor: 'server' }),
      next: null,
    });

    detail();

    expect(await screen.findByRole('article', { name: 'Error: exit code 2' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '1 problem' })).toHaveAttribute('href', '#problem-event-1');
    expect(screen.queryByText('boom from the document')).not.toBeInTheDocument();
    expect(screen.queryByText('claude-opus · 2.5s')).not.toBeInTheDocument();
    expect(getStepEvents).toHaveBeenCalledWith('run-1', 'implement', 0);
  });

  it('shows no problem card, chip or header link for an answer and an agent command with exit 1', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 4, visits: [visitView()] }));
    vi.mocked(getStepEvents).mockResolvedValue({
      events: [
        ...commandEvents(1, 'a', { executable: 'git', exitCode: 1, actor: 'server', answer: true }),
        ...commandEvents(3, 'b', { executable: 'make', exitCode: 1 }),
      ],
      next: null,
    });

    detail();

    expect(await screen.findByText(/make/)).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: /Error/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /problem/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /problem/ })).not.toBeInTheDocument();
  });

  it('reads the events of the run to link a received issue to its source', async () => {
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        visits: [
          visitView({
            documents: [{ kind: 'issues', attempt: 1, body: '[{"id":"i-1"}]', createdAt: '2026-01-01T00:00:00.000Z' }],
          }),
        ],
      }),
    );
    vi.mocked(getStepEvents).mockImplementation((_key, name) =>
      Promise.resolve({
        events:
          name === null
            ? [
                stepEvent(
                  1,
                  { kind: 'issue.opened', issueId: 'i-1', source: 'pipeline', title: 'lint failed' },
                  { step: 'pipeline' },
                ),
              ]
            : [stepEvent(5, { kind: 'handoff.received', handoffId: 3, issueIds: ['i-1'] })],
        next: null,
      }),
    );

    detail();

    expect(await screen.findByRole('link', { name: 'lint failed' })).toHaveAttribute('href', '#problem-event-1');
    expect(getStepEvents).toHaveBeenCalledWith('run-1', null, 0);
  });

  it('shows the events of a running step as they arrive and never reads the whole list again', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 2, visits: [visitView({ status: 'running' })] }));
    const all = [
      ...commandEvents(1, 'a', { executable: 'cmd-one' }),
      ...commandEvents(3, 'b', { executable: 'cmd-two' }),
      ...commandEvents(5, 'c', { executable: 'cmd-three' }),
      ...commandEvents(7, 'd', { executable: 'cmd-four' }),
    ];
    vi.mocked(getStepEvents).mockImplementation((_key, name, after) =>
      Promise.resolve({
        events: name === null ? [] : all.filter((event) => event.seq > (after ?? 0) && event.seq <= held),
        next: null,
      }),
    );
    let held = 2;

    detail();
    expect(await screen.findByText(/cmd-one/)).toBeInTheDocument();

    for (const [seq, name] of [
      [4, 'cmd-two'],
      [6, 'cmd-three'],
      [8, 'cmd-four'],
    ] as const) {
      held = seq;
      act(() => receive('events', { key: 'run-1', step: 'implement', seq }));
      expect(await screen.findByText(new RegExp(name))).toBeInTheDocument();
      expect(getStepEvents).toHaveBeenLastCalledWith('run-1', 'implement', seq - 2);
    }
    expect(screen.getByText(/cmd-one/)).toBeInTheDocument();
    // After the first load, no request reads the list from the start.
    const [, ...later] = vi.mocked(getStepEvents).mock.calls;
    expect(later).toHaveLength(3);
    expect(later.every(([, , after]) => (after ?? 0) > 0)).toBe(true);
  });

  it('keeps the log of a step with no events, marked legacy', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ attemptId: 'att-1', logBytes: 12 })] }));
    vi.mocked(getRunLogPage).mockResolvedValue({ text: 'old log line\n', from: 0, length: 12 });

    detail();

    expect(await screen.findByText('legacy: details not recorded')).toBeInTheDocument();
    expect(screen.getByText('old log line')).toBeInTheDocument();
  });

  describe('the raw log of an agent visit', () => {
    const agentVisit = visitView({ attemptId: 'att-1', model: 'claude-opus', logBytes: 0 });
    beforeEach(() => {
      vi.mocked(getStepEvents).mockResolvedValue({
        events: [stepEvent(1, { kind: 'agent.message', text: 'Starting on the plan.', chars: 21 })],
        next: null,
      });
      vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([transcriptMessage(1, 'reading the plan')]));
    });

    it('shows the messages of the transcript read for the visit’s attempt, and reads no file log', async () => {
      vi.mocked(getStep).mockResolvedValue(stepView({ visits: [agentVisit] }));

      detail();

      expect(await screen.findByText('reading the plan')).toBeInTheDocument();
      expect(getRunTranscript).toHaveBeenCalledWith('run-1', 'implement', { attempt: 'att-1' });
      expect(getRunLogPage).not.toHaveBeenCalled();
      expect(screen.queryByText(/full transcript was removed/)).not.toBeInTheDocument();
    });

    it('says the full transcript was removed for a run whose files were removed', async () => {
      vi.mocked(getStep).mockResolvedValue(stepView({ visits: [agentVisit], filesRemoved: true }));
      vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([]));

      detail();

      expect(await screen.findByText(/full transcript was removed with the run.s old files/)).toBeInTheDocument();
    });
  });

  describe('the log of a stored visit', () => {
    beforeEach(() => {
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          visits: [
            visitView({ id: 1, attempt: 1, attemptId: 'att-1', logBytes: 30 }),
            visitView({ id: 2, attempt: 2, attemptId: 'att-2', logBytes: 90_000 }),
          ],
        }),
      );
      vi.mocked(getRunLogPage).mockImplementation(async (_key, _step, attemptId, paging) => ({
        text: attemptId === 'att-1' ? 'first visit line\n' : paging?.before ? 'earlier line\n' : 'latest visit line\n',
        from: paging?.before ? 0 : 60_000,
        length: 90_000,
      }));
    });

    it('fetches the last bytes of the latest visit, and no other visit', async () => {
      detail();

      expect(await screen.findByText('latest visit line')).toBeInTheDocument();
      expect(getRunLogPage).toHaveBeenCalledWith('run-1', 'implement', 'att-2', { size: LOG_CHUNK });
    });

    it('loads the bytes before the first loaded ones when the log is scrolled to the top', async () => {
      detail();
      fireEvent.scroll(await screen.findByText('latest visit line'));

      expect(await screen.findByText('earlier line')).toBeInTheDocument();
      expect(getRunLogPage).toHaveBeenLastCalledWith('run-1', 'implement', 'att-2', {
        before: 60_000,
        size: LOG_CHUNK,
      });
    });

    it('fetches the log of another visit only when that visit is opened', async () => {
      detail();
      await screen.findByText('latest visit line');
      expect(getRunLogPage).not.toHaveBeenCalledWith('run-1', 'implement', 'att-1', expect.anything());

      await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: '1' }));

      expect(await screen.findByText('first visit line')).toBeInTheDocument();
      expect(getRunLogPage).toHaveBeenLastCalledWith('run-1', 'implement', 'att-1', { size: LOG_CHUNK });
    });
  });

  describe('the resource chart of a step window', () => {
    it('shows the chart of the containers the visit started', async () => {
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          visits: [
            visitView({
              durationMs: 180_000,
              samples: [{ at: '2026-01-01T00:00:00.000Z', cpu: 12, memory: 1024, source: 'agent' }],
            }),
          ],
        }),
      );
      detail();

      expect(await screen.findByRole('button', { name: /^Resources:/ })).toBeInTheDocument();
    });

    it('says so when the step started no container', async () => {
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          step: 'branch',
          visits: [visitView({ samples: [] })],
          descriptor: { name: 'branch', kind: 'server' },
        }),
      );
      detail({ step: 'branch' });

      expect(await screen.findByText('This step started no container.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Resources:/ })).not.toBeInTheDocument();
    });
  });

  describe('the checks window', () => {
    const commands = [
      {
        attempt: 'att-1',
        index: 0,
        repo: 'api',
        command: 'npm test',
        name: null,
        status: 'passed',
        startedAt: '2026-01-01T00:00:00.000Z',
        endedAt: '2026-01-01T00:00:05.000Z',
        exitCode: 0,
      },
      {
        attempt: 'att-1',
        index: 1,
        repo: 'api',
        command: 'npm run lint',
        name: null,
        status: 'failed',
        startedAt: '2026-01-01T00:00:00.000Z',
        endedAt: '2026-01-01T00:02:03.000Z',
        exitCode: 2,
      },
      {
        attempt: 'att-1',
        index: 2,
        repo: 'web',
        command: 'npm run build',
        name: null,
        status: 'running',
        startedAt: '2026-01-01T00:00:00.000Z',
        endedAt: null,
        exitCode: null,
      },
      {
        attempt: 'att-1',
        index: 3,
        repo: 'web',
        command: 'npm run e2e',
        name: null,
        status: 'waiting',
        startedAt: null,
        endedAt: null,
        exitCode: null,
      },
      {
        attempt: 'att-1',
        index: 4,
        repo: 'web',
        command: 'npm run docs',
        name: null,
        status: 'skipped',
        startedAt: null,
        endedAt: null,
        exitCode: 0,
      },
      {
        attempt: 'att-0',
        index: 0,
        repo: 'api',
        command: 'npm test',
        name: null,
        status: 'failed',
        startedAt: null,
        endedAt: null,
        exitCode: 1,
      },
    ] as const;

    beforeEach(() => {
      vi.mocked(getRunLogPage).mockResolvedValue({ text: '', from: 0, length: 0 });
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          step: 'checks',
          visits: [visitView({ attemptId: 'att-1', status: 'running' })],
          descriptor: { name: 'checks', kind: 'server' },
          commands: commands.map((command) => ({ ...command })),
        }),
      );
    });

    it('lists the commands of the visit with their status, duration and exit code', async () => {
      detail({ step: 'checks' });

      await screen.findByRole('button', { name: /npm run lint/ });
      const lines = screen.getAllByRole('listitem').filter((line) => within(line).queryByRole('button'));
      expect(lines).toHaveLength(4);
      expect(lines.map((line) => within(line).getByText(/^(queued|running|passed|failed)$/).textContent)).toEqual([
        'passed',
        'failed',
        'running',
        'queued',
      ]);
      expect(screen.getByText('skipped')).toBeInTheDocument();
      expect(lines[1]).toHaveTextContent('2m 3s');
      expect(lines[1]).toHaveTextContent('exit 2');
    });

    it('shows the name of a command and falls back to the command line when it has none', async () => {
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          step: 'checks',
          visits: [visitView({ attemptId: 'att-1', status: 'running' })],
          descriptor: { name: 'checks', kind: 'server' },
          commands: [
            { ...commands[0], name: 'server tests' },
            { ...commands[1], name: null },
          ],
        }),
      );
      detail({ step: 'checks' });

      const user = userEvent.setup({ delay: null });
      expect(await screen.findByRole('button', { name: 'Show server tests' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /npm run lint/ })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Show server tests' }));
      expect(screen.getByText('npm test')).toBeInTheDocument();
    });

    it('shows passed/run, the skipped count and the slowest command in the header', async () => {
      detail({ step: 'checks' });

      expect(await screen.findByText(/^1\/4 passed · 1 skipped · slowest: npm run lint 2m 3s$/)).toBeInTheDocument();
    });

    it('opens the full output of a finished command from its stored file', async () => {
      vi.mocked(getRunLogPage).mockResolvedValue({
        text: '$ npm run lint\nerror: no-unused-vars\nexit 2\n',
        from: 0,
        length: 40,
      });
      detail({ step: 'checks' });

      const output = await screen.findByLabelText('Output of npm run lint');
      await waitFor(() => expect(output).toHaveTextContent('error: no-unused-vars'));
      expect(getRunLogPage).toHaveBeenCalledWith('run-1', 'checks', 'att-1', { size: LOG_CHUNK, command: 1 });
    });

    it('streams the output of a running command as it arrives', async () => {
      const user = userEvent.setup({ delay: null });
      detail({ step: 'checks' });
      await user.click(await screen.findByRole('button', { name: 'Show npm run build' }));

      act(() =>
        receive('log', {
          key: 'run-1',
          step: 'checks',
          command: 2,
          at: 0,
          text: '$ npm run build\ncompiling 12 files\n',
          samples: [],
        }),
      );

      expect(await screen.findByLabelText('Output of npm run build')).toHaveTextContent('compiling 12 files');
      expect(getRunLogPage).not.toHaveBeenCalledWith(
        'run-1',
        'checks',
        'att-1',
        expect.objectContaining({ command: 2 }),
      );
    });

    it('shows the rows of a second visit as the live flow delivers them, never "no check commands" while it runs', async () => {
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          step: 'checks',
          visits: [visitView({ attemptId: 'att-2', status: 'running' })],
          descriptor: { name: 'checks', kind: 'server' },
          commands: [],
        }),
      );
      const props = {
        runKey: 'run-1',
        step: 'checks',
        live: true,
        revision: '2026-01-01T00:00:00.000Z',
        visitMark: '1:running',
        now: 0,
        attempts: 1,
      };
      const { rerender } = render(<StepDetail {...props} />, { wrapper: Wrapper });

      expect(await screen.findByText('0/0 passed')).toBeInTheDocument();
      expect(screen.queryByText(/no check commands/)).toBeNull();

      const live = [0, 1].map((index) => ({
        ...commands[0],
        attempt: 'att-2',
        index,
        status: index === 0 ? 'passed' : 'running',
      }));
      rerender(<StepDetail {...props} liveCommands={live as unknown as CheckCommandView[]} />);

      expect(await screen.findByText(/^1\/2 passed/)).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: /^Show / })).toHaveLength(2);
      expect(screen.queryByText(/no check commands/)).toBeNull();
    });
  });
});
