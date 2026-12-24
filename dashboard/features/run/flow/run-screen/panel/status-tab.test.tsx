import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { receive } from '../../../../../test/environment/fake-socket';
import { getRunLogPage, getStep, getStepEvents } from '../../../../../lib/endpoints/endpoints';
import type { CheckCommandView } from '@contract/api';
import { runFilesView, stepView, visitView } from '../../../../../test/fixtures/fixtures';
import { localTime } from '../../../../../lib/format/format';
import { restartWaitSentence, NO_SAMPLES_AFTER_RESTART } from '@contract/states/restart-wait';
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
  return renderPanel({ ...options });
}

const Wrapper = PanelWrapper;

/** The word and figure of the figures line, as one element. */
const figure = (text: string) =>
  screen.getByText((_, element) => element?.tagName === 'SPAN' && element.textContent === text);

beforeEach(() => {
  vi.mocked(getStepEvents).mockResolvedValue({ events: [], next: null });
  vi.mocked(getStep).mockResolvedValue(stepView());
});

describe('StatusTab', () => {
  it('says in plain words why the step sent work back', async () => {
    detail({ step: 'checks', returnWords: 'Checks sent it back: dashboard tests' });

    expect(await screen.findByText('Checks sent it back')).toBeInTheDocument();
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

    expect(await screen.findByText('Checks sent it back')).toBeInTheDocument();
    expect(await screen.findByText(/Interrupted at .* by a server restart/)).toBeInTheDocument();
  });

  it('keeps the restart wait sentence beside the words of a return', async () => {
    const restartedAt = '2026-01-01T10:00:00.000Z';
    vi.mocked(getStep).mockResolvedValue(stepView({ visits: [visitView({ status: 'running', samples: [] })] }));
    detail({ step: 'checks', runStatus: 'running', restartedAt, returnWords: 'Checks sent it back: lint' });

    expect(await screen.findByText(restartWaitSentence(restartedAt, localTime))).toBeInTheDocument();
    expect(screen.getByText('Checks sent it back')).toBeInTheDocument();
  });

  it('says nothing about a return for a step that sent none', async () => {
    detail();

    await screen.findByText('This step started no container.');
    expect(screen.queryByText(/sent it back/)).toBeNull();
  });

  it('shows a cut attempt with the sentence of its interruption', async () => {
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

      expect(await screen.findByRole('button', { name: 'Resources' })).toBeInTheDocument();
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
      expect(screen.queryByRole('button', { name: 'Resources' })).not.toBeInTheDocument();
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
      vi.mocked(getRunLogPage).mockResolvedValue({ text: '', from: 0, length: 0, messages: [] });
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          step: 'checks',
          visits: [visitView({ attemptId: 'att-1', status: 'running' })],
          descriptor: { name: 'checks', kind: 'server' },
          commands: commands.map((command) => ({ ...command })),
        }),
      );
    });

    it('draws one total chart after the command rows', async () => {
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          step: 'checks',
          descriptor: { name: 'checks', kind: 'server' },
          commands: [...commands] as CheckCommandView[],
          visits: [
            visitView({
              attemptId: 'att-1',
              status: 'done',
              samples: [
                { at: '2026-01-01T00:00:00.000Z', cpu: 10, memory: 100, source: '0' },
                { at: '2026-01-01T00:00:01.000Z', cpu: 20, memory: 200, source: '1' },
              ],
            }),
          ],
        }),
      );
      detail({ step: 'checks' });

      const chart = await screen.findByRole('button', { name: 'Resources' });
      const list = await screen.findByRole('button', { name: /npm run lint/ });
      expect(screen.getAllByRole('button', { name: 'Resources' })).toHaveLength(1);
      expect(list.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
      expect(screen.getAllByText('skipped')).toHaveLength(2);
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

    it('shows the counts and the summary card of the attempt, with the time in line and the time they ran', async () => {
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          step: 'checks',
          visits: [visitView({ attemptId: 'att-1', status: 'running', preparedMs: 10_260_000 })],
          descriptor: { name: 'checks', kind: 'server' },
          commands: commands.map((command) => ({ ...command })),
        }),
      );
      detail({ step: 'checks' });

      const card = within(await screen.findByLabelText('Checks summary'));
      expect(card.getByText('1 of 4 checks failed')).toBeInTheDocument();
      expect(card.getByText('Passed').nextSibling).toHaveTextContent('1');
      expect(card.getByText('Failed').nextSibling).toHaveTextContent('1');
      expect(card.getByText('Skipped').nextSibling).toHaveTextContent('1');
      expect(card.getByText('no change in their paths')).toBeInTheDocument();
      expect(card.getByText('2h 51m')).toBeInTheDocument();
      expect(figure('passed1')).toBeInTheDocument();
      expect(figure('in line2h 51m')).toBeInTheDocument();
      expect(screen.queryByText(/slowest/)).toBeNull();
    });

    it('opens the full output of a finished command from its stored file', async () => {
      vi.mocked(getRunLogPage).mockResolvedValue({
        text: '$ npm run lint\nerror: no-unused-vars\nexit 2\n',
        from: 0,
        length: 40,
        messages: [],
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
      const props = panelProps({ step: 'checks', runStatus: 'running', attempts: 1 });
      const { rerender } = render(<StepPanel {...props} />, { wrapper: Wrapper });

      await waitFor(() => expect(figure('passed0')).toBeInTheDocument());
      expect(screen.queryByText(/no check commands/)).toBeNull();

      const live = [0, 1].map((index) => ({
        ...commands[0],
        attempt: 'att-2',
        index,
        status: index === 0 ? 'passed' : 'running',
      }));
      rerender(<StepPanel {...props} flow={{ ...props.flow, checkCommands: live as unknown as CheckCommandView[] }} />);

      await waitFor(() => expect(figure('passed1')).toBeInTheDocument());
      expect(screen.getAllByRole('button', { name: /^Show / })).toHaveLength(2);
      expect(screen.queryByText(/no check commands/)).toBeNull();
    });
  });

  describe('what the step runs now and who sent work back', () => {
    const since = '2026-01-01T00:00:00.000Z';
    const at = Date.parse('2026-01-01T00:01:13.000Z');
    const runningView = (now?: { command: string; since: string }) =>
      stepView({ visits: [visitView({ status: 'running', samples: [], ...(now ? { now } : {}) })] });

    function renderLive() {
      const props = panelProps({ runStatus: 'running' });
      return render(<StepPanel {...props} now={at} />, { wrapper: Wrapper });
    }

    it('shows the command a live step runs now with its running time and a link to Output', async () => {
      vi.mocked(getStep).mockResolvedValue(runningView({ command: 'npx jest --seed=1', since }));
      renderLive();

      expect(await screen.findByText('npx jest --seed=1')).toBeInTheDocument();
      expect(screen.getByText('Now')).toBeInTheDocument();
      expect(screen.getByText('Now').parentElement).toHaveTextContent('1m 13s');
      await userEvent.click(screen.getByRole('button', { name: 'Output →' }));
      expect(window.location.search).toBe('?tab=output');
    });

    it('keeps the step’s images as one strip after the Now line and before Resources, and none when it has none', async () => {
      vi.mocked(getStep).mockResolvedValue(
        stepView({
          visits: [
            visitView({
              status: 'running',
              now: { command: 'npx jest', since },
              samples: [{ at: since, cpu: 10, memory: 100, source: 'agent' }],
            }),
          ],
        }),
      );
      const { unmount } = detail({ runStatus: 'running', flow: { files: runFilesView() } });

      const strip = await screen.findByRole('region', { name: 'Images' });
      const resources = screen.getByRole('region', { name: 'Resources' });
      expect(screen.getByText('Now').compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(strip.compareDocumentPosition(resources) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      unmount();

      detail({ runStatus: 'running', flow: { files: runFilesView({ images: [] }) } });
      await screen.findByRole('region', { name: 'Resources' });
      expect(screen.queryByRole('region', { name: 'Images' })).toBeNull();
    });

    it('shows no Now line for a step with no command open', async () => {
      vi.mocked(getStep).mockResolvedValue(runningView());
      renderLive();

      await screen.findByText('running');
      expect(screen.queryByText('Now')).toBeNull();
    });

    it('moves the Now line and shows the slowest wait when a later view of the step arrives', async () => {
      vi.mocked(getStep).mockResolvedValue(runningView({ command: 'npm ci', since }));
      renderLive();
      expect(await screen.findByText('npm ci')).toBeInTheDocument();

      const next = { command: 'npm test', since: '2026-01-01T00:01:00.000Z' };
      const slowestPrepared = { command: 'git add -A', ms: 330_000 };
      act(() =>
        receive('step', {
          key: 'run-1',
          step: 'implement',
          part: {
            changed: {
              visits: runningView(next).visits.map((visit) => ({ ...visit, preparedMs: 338_000, slowestPrepared })),
            },
            removed: [],
          },
        }),
      );

      expect(await screen.findByText('npm test')).toBeInTheDocument();
      expect(screen.queryByText('npm ci')).toBeNull();
      expect(screen.getByText('slowest before the attempt: git add -A 5m 30s')).toBeInTheDocument();
    });

    it('tells why the work came back to implement and links to the step that sent it', async () => {
      vi.mocked(getStep).mockResolvedValue(runningView());
      detail({
        runStatus: 'running',
        flow: {
          returns: [
            {
              counter: 'review',
              count: 4,
              from: 'code-review',
              to: 'implement',
              at: '2026-01-01T09:06:00.000Z',
              words: 'Code review sent it back: requirements, code',
              why: 'The task stays unmet while implement changes nothing.',
            },
            {
              counter: 'checks',
              count: 1,
              from: 'checks',
              to: 'implement',
              at: '2026-01-01T08:00:00.000Z',
              words: 'Checks sent it back: lint',
            },
          ],
        },
      });

      expect(await screen.findByText('Code review sent it back')).toBeInTheDocument();
      expect(screen.queryByText('Checks sent it back')).toBeNull();
      expect(screen.getByText(`${localTime('2026-01-01T09:06:00.000Z')}`)).toBeInTheDocument();
      expect(screen.getByText('· requirements, code')).toBeInTheDocument();
      expect(screen.getByText('The task stays unmet while implement changes nothing.')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Open the review →' }));
      expect(window.location.pathname).toBe('/runs/run-1/code-review');
    });

    it('tells the rebase words on the step a rebase sent the run from', async () => {
      vi.mocked(getStep).mockResolvedValue(runningView());
      const words = 'The target branch moved and the run was rebased; the conflict went to implement';
      detail({
        step: 'checks',
        boardStatus: 'returned',
        flow: {
          returns: [
            {
              counter: 'checks',
              count: 1,
              from: 'checks',
              to: 'implement',
              at: '2026-01-01T08:00:00.000Z',
              words: 'Checks sent it back: lint',
            },
            {
              counter: 'rebase',
              count: 1,
              from: 'checks',
              to: 'implement',
              at: '2026-01-01T09:00:00.000Z',
              words,
            },
          ],
        },
      });

      expect(await screen.findByText(words)).toBeInTheDocument();
      expect(screen.queryByText('Checks sent it back')).toBeNull();
    });

    it('does not tell implement of a rebase that went to checks', async () => {
      vi.mocked(getStep).mockResolvedValue(runningView());
      const words = 'The target branch moved and the run was rebased; it went on to checks';
      detail({
        runStatus: 'running',
        flow: {
          returns: [
            {
              counter: 'review',
              count: 1,
              from: 'code-review',
              to: 'implement',
              at: '2026-01-01T08:00:00.000Z',
              words: 'Code review sent it back: quality',
            },
            {
              counter: 'rebase',
              count: 1,
              from: 'pipeline',
              to: 'checks',
              at: '2026-01-01T09:00:00.000Z',
              words,
            },
          ],
        },
      });

      expect(await screen.findByText('Code review sent it back')).toBeInTheDocument();
      expect(screen.queryByText(words)).toBeNull();
    });

    it('offers no link on the step that sent the work back itself', async () => {
      detail({ step: 'checks', returnWords: 'Checks sent it back: lint' });

      expect(await screen.findByText('Checks sent it back')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Open / })).toBeNull();
    });
  });
});
