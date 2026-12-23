import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emitted, receive } from '../../../../../test/environment/fake-socket';
import { getRunLogPage, getRunTranscript, getStep, getStepEvents } from '../../../../../lib/endpoints/endpoints';
import { stepView, transcriptMessage, transcriptPage, visitView } from '../../../../../test/fixtures/fixtures';
import { commandEvents, stepEvent } from '../../../../../test/fixtures/step-events';
import { LOG_CHUNK } from '../../../logs/paged-log';

vi.mock('../../../../../lib/endpoints/endpoints', () => ({
  getStep: vi.fn(),
  getStepEvents: vi.fn(),
  getRunLogPage: vi.fn(),
  getRunTranscript: vi.fn(),
}));
vi.mock('../../../../../lib/live', async () =>
  (await import('../../../../../test/environment/fake-socket')).fakeLive(),
);

import { PanelWrapper, panelProps, renderPanel, type PanelOptions } from '../../../../../test/render/panel-render';
import { StepPanel } from './step-panel';

function detail(options: PanelOptions = {}) {
  return renderPanel({ tab: 'output', ...options });
}

beforeEach(() => {
  emitted.mockClear();
  vi.mocked(getStepEvents).mockResolvedValue({ events: [], next: null });
  vi.mocked(getStep).mockResolvedValue(stepView());
});

describe('OutputTab', () => {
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

  it('shows the error of the events read with Retry, and reads them again on Retry', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 3, visits: [visitView()] }));
    vi.mocked(getStepEvents).mockRejectedValueOnce(new Error('events are gone'));

    detail();

    expect(await screen.findByText('events are gone')).toBeInTheDocument();
    vi.mocked(getStepEvents).mockResolvedValue({ events: commandEvents(1, 's', { executable: 'make' }), next: null });
    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByText('events are gone')).not.toBeInTheDocument());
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

  it('shows the events of a running step as their parts arrive, with no further read', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 2, visits: [visitView({ status: 'running' })] }));
    const all = [
      ...commandEvents(1, 'a', { executable: 'cmd-one' }),
      ...commandEvents(3, 'b', { executable: 'cmd-two' }),
      ...commandEvents(5, 'c', { executable: 'cmd-three' }),
      ...commandEvents(7, 'd', { executable: 'cmd-four' }),
    ];
    vi.mocked(getStepEvents).mockImplementation((_key, name, after) =>
      Promise.resolve({
        events: name === null ? [] : all.filter((event) => event.seq > (after ?? 0) && event.seq <= 2),
        next: null,
      }),
    );
    detail();
    expect(await screen.findByText(/cmd-one/)).toBeInTheDocument();

    for (const [seq, name] of [
      [4, 'cmd-two'],
      [6, 'cmd-three'],
      [8, 'cmd-four'],
    ] as const) {
      const part = { appended: all.filter((event) => event.seq > seq - 2 && event.seq <= seq) };
      act(() => receive('events', { key: 'run-1', step: 'implement', part }));
      expect(await screen.findByText(new RegExp(name))).toBeInTheDocument();
    }
    expect(screen.getByText(/cmd-one/)).toBeInTheDocument();
    // After the first load, no request reads the list again.
    expect(getStepEvents).toHaveBeenCalledTimes(1);
  });

  it('keeps the log of a step with no events, marked legacy', async () => {
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ attemptId: 'att-1', logBytes: 12 })] }));
    vi.mocked(getRunLogPage).mockResolvedValue({
      text: 'old log line\n',
      from: 0,
      length: 12,
      messages: [{ type: 'note', text: 'old log line', code: null }],
    });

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
      vi.mocked(getRunLogPage).mockImplementation(async (_key, _step, attemptId, paging) => {
        const line = attemptId === 'att-1' ? 'first visit line' : paging?.before ? 'earlier line' : 'latest visit line';
        return {
          text: `${line}\n`,
          from: paging?.before ? 0 : 60_000,
          length: 90_000,
          messages: [{ type: 'note', text: line, code: null }],
        };
      });
    });

    it('fetches the last bytes of the latest visit, and no other visit', async () => {
      detail();

      expect(await screen.findByText('latest visit line')).toBeInTheDocument();
      expect(getRunLogPage).toHaveBeenCalledWith('run-1', 'implement', 'att-2', {
        size: LOG_CHUNK,
        messages: true,
      });
    });

    it('loads the bytes before the first loaded ones when the log is scrolled to the top', async () => {
      detail();
      fireEvent.scroll(await screen.findByText('latest visit line'));

      expect(await screen.findByText('earlier line')).toBeInTheDocument();
      expect(getRunLogPage).toHaveBeenLastCalledWith('run-1', 'implement', 'att-2', {
        before: 60_000,
        size: LOG_CHUNK,
        messages: true,
      });
    });

    it('fetches the log of another visit only when that visit is opened', async () => {
      detail();
      await screen.findByText('latest visit line');
      expect(getRunLogPage).not.toHaveBeenCalledWith('run-1', 'implement', 'att-1', expect.anything());

      await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: '1' }));

      expect(await screen.findByText('first visit line')).toBeInTheDocument();
      expect(getRunLogPage).toHaveBeenLastCalledWith('run-1', 'implement', 'att-1', {
        size: LOG_CHUNK,
        messages: true,
      });
    });
  });

  it("marks the plan step's checklist items by the latest revision of the page read", async () => {
    const body = JSON.stringify({
      prompt: 'Do it',
      plan: { name: 'P', overview: '', items: ['Create the table', 'Add request logging'] },
    });
    vi.mocked(getStep).mockResolvedValue(
      stepView({
        visits: [
          visitView({ documents: [{ kind: 'requirements', attempt: 1, body, createdAt: '2026-01-01T00:00:00.000Z' }] }),
        ],
      }),
    );

    detail({
      step: 'plan',
      flow: {
        planRevision: {
          version: 2,
          reason: 'You asked for logging',
          summary: 'Logging added',
          added: ['Add request logging'],
          changed: [],
          dropped: [],
          at: '2026-01-01T00:00:00.000Z',
        },
      },
    });

    expect(await screen.findByText('New in this plan')).toBeInTheDocument();
  });
  describe('the rows of the transcript', () => {
    const launch = { runtime: 'claude', model: 'opus', tools: 'write' as const, chatId: null, resumed: false };

    it('opens the whole command and output of a row', async () => {
      vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 2, visits: [visitView()] }));
      vi.mocked(getStepEvents).mockResolvedValue({
        events: commandEvents(1, 's', { executable: 'make', args: ['test'], output: 'all green' }),
        next: null,
      });
      detail();

      const row = await screen.findByRole('button', { name: /make test/ });
      expect(screen.queryByText('all green')).not.toBeInTheDocument();
      await userEvent.setup({ delay: null }).click(row);

      expect(screen.getByText('all green')).toBeInTheDocument();
    });

    it('counts the filters and writes the chosen one to the URL', async () => {
      vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 4, visits: [visitView()] }));
      vi.mocked(getStepEvents).mockResolvedValue({
        events: [
          stepEvent(1, { kind: 'agent.launched', ...launch }),
          stepEvent(2, { kind: 'agent.message', text: 'Looking around', chars: 14 }),
          stepEvent(3, {
            kind: 'agent.tool',
            tool: 'Edit',
            target: 'a.ts',
            status: 'ok',
            durationMs: 5,
            resultLine: '',
          }),
          ...commandEvents(4, 's', { executable: 'make' }),
        ],
        next: null,
      });
      detail();

      await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: 'Notes 1' }));

      expect(window.location.search).toContain('filter=notes');
      expect(screen.getByText('Looking around')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /make/ })).not.toBeInTheDocument();
    });

    it('opens the launch context from Prompt and context', async () => {
      vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 3, visits: [visitView()] }));
      vi.mocked(getStepEvents).mockResolvedValue({
        events: [
          stepEvent(1, {
            kind: 'context.manifest',
            sections: [{ heading: 'prompt', size: 2283 }],
            artifacts: ['/work/swarmloop'],
            cut: [],
          }),
          stepEvent(2, { kind: 'agent.launched', ...launch }),
        ],
        next: null,
      });
      detail();

      await userEvent.setup({ delay: null }).click(await screen.findByRole('button', { name: 'Prompt and context' }));

      const dialog = screen.getByRole('dialog', { name: 'Prompt and context' });
      expect(within(dialog).getByText('Context: prompt 2.3k chars, workspace: swarmloop')).toBeInTheDocument();
    });

    it('keeps the newest row in view while Follow is on', async () => {
      vi.mocked(getStep).mockResolvedValue(stepView({ eventsCursor: 2, visits: [visitView({ status: 'running' })] }));
      const all = [
        ...commandEvents(1, 'a', { executable: 'cmd-one' }),
        ...commandEvents(3, 'b', { executable: 'cmd-two' }),
      ];
      vi.mocked(getStepEvents).mockImplementation((_key, name) =>
        Promise.resolve({ events: name === null ? [] : all.filter((event) => event.seq <= 2), next: null }),
      );
      detail();
      await screen.findByText(/cmd-one/);
      const box = screen.getByTestId('transcript-feed');
      Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 1000 });
      Object.defineProperty(box, 'clientHeight', { configurable: true, value: 100 });
      box.scrollTop = 0;

      act(() =>
        receive('events', { key: 'run-1', step: 'implement', part: { appended: all.filter((e) => e.seq > 2) } }),
      );

      expect(await screen.findByText(/cmd-two/)).toBeInTheDocument();
      expect(box.scrollTop).toBe(1000);
    });
  });

  describe('when it reads', () => {
    it('reads the events and the transcript once when opened, watches the transcript of a running attempt, and reads nothing on a switch back', async () => {
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          eventsCursor: 1,
          visits: [visitView({ status: 'running', attemptId: 'att-1', model: 'claude-opus', logBytes: 0 })],
        }),
      );
      vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([transcriptMessage(1, 'reading the plan')]));
      vi.mocked(getStepEvents).mockResolvedValue({
        events: [
          stepEvent(1, {
            kind: 'agent.launched',
            runtime: 'claude',
            model: 'opus',
            tools: 'write',
            chatId: null,
            resumed: false,
          }),
        ],
        next: null,
      });
      const props = panelProps({ runStatus: 'running' });
      const { rerender } = render(<StepPanel {...props} urlTab="status" />, { wrapper: PanelWrapper });
      await screen.findByText('running');
      expect(getStepEvents).not.toHaveBeenCalled();
      expect(getRunTranscript).not.toHaveBeenCalled();
      expect(emitted).not.toHaveBeenCalledWith('transcript', expect.anything());

      rerender(<StepPanel {...props} urlTab="output" />);

      await waitFor(() => expect(getStepEvents).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(getRunTranscript).toHaveBeenCalledTimes(1));
      expect(emitted).toHaveBeenCalledWith('transcript', { key: 'run-1', step: 'implement', attempt: 'att-1' });

      rerender(<StepPanel {...props} urlTab="status" />);
      rerender(<StepPanel {...props} urlTab="output" />);
      expect(getStepEvents).toHaveBeenCalledTimes(1);
      expect(getRunTranscript).toHaveBeenCalledTimes(1);
    });
  });
});
