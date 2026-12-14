import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCallTexts, getFlow, getHistory, getRunLogPage, getRunTranscript } from '../../../lib/endpoints/endpoints';
import { when } from '../../../lib/format/format';
import userEvent from '@testing-library/user-event';
import { receive } from '../../../test/environment/fake-socket';
import { flowView, historyView, runSummary, transcriptMessage, transcriptPage } from '../../../test/fixtures/fixtures';
import { runsPage } from '../../../test/fixtures/runs-page';
import { expectNoRawJson } from '../../../test/render/raw-json';
import { LiveBridgeProvider } from '../../shell';
import { LOG_CHUNK } from './paged-log';
import { HistoryScreen } from './screen';

vi.mock('../../../lib/endpoints/endpoints', () => ({
  getCallTexts: vi.fn(),
  getFlow: vi.fn(),
  getHistory: vi.fn(),
  getRunLogPage: vi.fn(),
  getRunTranscript: vi.fn(),
}));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

describe('HistoryScreen', () => {
  beforeEach(() => {
    vi.mocked(getFlow).mockRejectedValue(new Error('no flow'));
  });

  it('shows a skeleton first, then the run key and a link back to the flow', async () => {
    vi.mocked(getHistory).mockResolvedValue(historyView());

    render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });

    expect(screen.getByLabelText('Loading history')).toBeInTheDocument();
    expect(screen.queryByText('Loading history.')).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'run-1' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the flow' })).toHaveAttribute('href', '/runs/run-1');
    expect(getHistory).toHaveBeenCalledWith('run-1');
  });

  it('shows the error when the history fails to load', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getHistory).mockRejectedValueOnce(new Error('history unavailable')).mockResolvedValue(historyView());

    render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText(/history unavailable/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'run-1' })).toBeInTheDocument();
    expect(screen.queryByText(/history unavailable/)).not.toBeInTheDocument();
  });

  it('is titled with the title of the run and sets the tab, with the key as the fallback', async () => {
    vi.mocked(getHistory).mockResolvedValue(historyView());
    render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });
    expect(await screen.findByRole('heading', { name: 'run-1' })).toBeInTheDocument();
    expect(document.title).toBe('run-1 · swarmloop');

    act(() =>
      receive('runs', runsPage([{ ...runSummary(), key: 'run-1', title: 'Add a stats page' }], { part: 'active' })),
    );

    expect(screen.getByRole('heading', { name: 'Add a stats page' })).toBeInTheDocument();
    expect(document.title).toBe('Add a stats page · swarmloop');
  });

  it('is titled from the flow of a run that the list has not loaded', async () => {
    vi.mocked(getHistory).mockResolvedValue(historyView());
    vi.mocked(getFlow).mockResolvedValue(flowView({ title: 'An old run' }));

    render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });
    await act(async () => {});

    expect(screen.getByRole('heading', { name: 'An old run' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('An old run · swarmloop'));
    expect(getFlow).toHaveBeenCalledTimes(1);
    expect(getFlow).toHaveBeenCalledWith('run-1');
  });

  it('lists each prompt without its texts and loads them when it is opened', async () => {
    const user = userEvent.setup({ delay: null });
    vi.mocked(getHistory).mockResolvedValue(
      historyView({ exchanges: [{ stepStatId: 1, id: 7, model: 'claude-opus', durationMs: 2500 }] }),
    );
    vi.mocked(getCallTexts).mockResolvedValue({ request: 'list files', response: 'three files' });
    render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });

    await user.click(await screen.findByText('Prompts'));
    await user.click(await screen.findByRole('button', { name: /claude-opus · / }));

    expect(await screen.findByText('list files')).toBeInTheDocument();
    expect(screen.getByText('three files')).toBeInTheDocument();
    expect(getCallTexts).toHaveBeenCalledWith('run-1', 7);
  });

  it('shows the documents by kind: the requirements structured, JSON as a table, the log as a transcript', async () => {
    const user = userEvent.setup({ delay: null });
    const at = { attempt: 1, createdAt: 't' };
    vi.mocked(getHistory).mockResolvedValue(
      historyView({
        documents: [
          { kind: 'requirements', body: JSON.stringify({ prompt: 'Ship the field', plan: { items: ['one'] } }), ...at },
          { kind: 'issues', body: JSON.stringify([{ title: 'a bug', tags: ['x', 'y'], meta: { line: 3 } }]), ...at },
          { kind: 'log', body: '{"type":"system","subtype":"init"}\n', ...at },
        ],
      }),
    );
    render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });
    await user.click(await screen.findByText('Documents'));
    for (const kind of ['requirements', 'issues', 'log']) {
      await user.click(screen.getByText(kind));
    }

    expect(screen.getByText('Prompt')).toBeInTheDocument();
    expect(screen.getByText('Ship the field')).toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByText('title: a bug; tags: x, y; meta: line: 3')).toBeInTheDocument();
    expectNoRawJson(document.body);
  });

  it('marks a return that only CI caught', async () => {
    const at = { createdAt: 't' };
    vi.mocked(getHistory).mockResolvedValue(
      historyView({
        loops: [
          { counter: 'pipeline', attempt: 1, reason: 'CI job docker failed; no check covers it', ciOnly: true, ...at },
          { counter: 'checks', attempt: 1, reason: 'required checks failed', ...at },
        ],
      }),
    );

    render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText(/pipeline 1: CI job docker failed.*CI only/)).toBeInTheDocument();
    expect(screen.getByText('checks 1: required checks failed')).toBeInTheDocument();
  });

  it('lists a relaunch with its time next to the returns, and does not count it as a return', async () => {
    vi.mocked(getHistory).mockResolvedValue(
      historyView({
        loops: [{ counter: 'checks', attempt: 1, reason: 'required checks failed', createdAt: 't' }],
        relaunches: [
          {
            at: '2026-11-22T02:13:57.000Z',
            reason: 'Rebased onto main',
            phases: ['checks', 'ci'],
            steps: ['checks', 'pipeline'],
            open: false,
          },
        ],
      }),
    );

    render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });

    expect(await screen.findByText(/Rebased onto main: checks and CI run again/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`^${when('2026-11-22T02:13:57.000Z')} · `))).toBeInTheDocument();
    expect(screen.getByText('checks 1: required checks failed')).toBeInTheDocument();
  });

  describe('the log of a visit', () => {
    const logged = (logBytes: number) => ({
      attemptId: 'att-1',
      logBytes,
      id: 1,
      step: 'implement',
      attempt: 1,
      model: null,
      durationMs: 1000,
      usd: 0,
      tokensIn: 0,
      tokensOut: 0,
      cpuPeak: 0,
      memPeak: 0,
    });

    it('lists a visit with log bytes, reads its last part and says how many bytes are left out', async () => {
      vi.mocked(getHistory).mockResolvedValue(historyView({ stats: [logged(9000)] }));
      vi.mocked(getRunLogPage).mockResolvedValue({ text: 'the end of the log\n', from: 8000, length: 9000 });
      const user = userEvent.setup({ delay: null });

      render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });
      await user.click(await screen.findByRole('button', { name: 'Documents' }));
      await user.click(await screen.findByRole('button', { name: 'log · implement · attempt 1' }));

      expect(await screen.findByText(/8000 bytes of earlier output are not shown/)).toBeInTheDocument();
      expect(getRunLogPage).toHaveBeenCalledWith('run-1', 'implement', 'att-1', { size: LOG_CHUNK });
    });

    it('lists an agent visit with no log bytes and reads its transcript, not a file', async () => {
      vi.mocked(getHistory).mockResolvedValue(historyView({ stats: [{ ...logged(0), model: 'claude-opus' }] }));
      vi.mocked(getRunTranscript).mockResolvedValue(transcriptPage([transcriptMessage(1, 'reading the plan')]));
      const user = userEvent.setup({ delay: null });

      render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });
      await user.click(await screen.findByRole('button', { name: 'Documents' }));
      await user.click(await screen.findByRole('button', { name: 'log · implement · attempt 1' }));

      expect(await screen.findByText('reading the plan')).toBeInTheDocument();
      expect(getRunTranscript).toHaveBeenCalledWith('run-1', 'implement', { attempt: 'att-1' });
      expect(getRunLogPage).not.toHaveBeenCalled();
    });

    it('lists no log for a visit with no log bytes', async () => {
      vi.mocked(getHistory).mockResolvedValue(historyView({ stats: [logged(0)] }));

      render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });
      await screen.findByRole('heading', { name: 'run-1' });

      expect(screen.queryByText('log · implement · attempt 1')).not.toBeInTheDocument();
    });
  });

  describe('the URL', () => {
    const stat = (id: number, step: string, attempt: number) => ({
      attemptId: null,
      logBytes: 0,
      id,
      step,
      attempt,
      model: null,
      durationMs: 1000,
      usd: 0,
      tokensIn: 0,
      tokensOut: 0,
      cpuPeak: 0,
      memPeak: 0,
    });
    const sample = (stepStatId: number, cpu: number) => ({ stepStatId, at: 't', cpu, memory: 1000, source: 's' });
    const visits = () =>
      historyView({
        stats: [stat(1, 'plan', 1), stat(2, 'plan', 2), stat(3, 'implement', 1)],
        samples: [sample(1, 11), sample(2, 22), sample(3, 33)],
        files: [
          { name: 'a', path: 'one.txt', body: 'first body' },
          { name: 'b', path: 'two.txt', body: 'second body' },
        ],
      });

    it('opens the last visit at /runs/<key>/history', async () => {
      vi.mocked(getHistory).mockResolvedValue(visits());
      render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });
      expect(await screen.findByText('CPU 0.3 cores')).toBeInTheDocument();
    });

    it('opens the visit the path names', async () => {
      window.history.pushState(null, '', '/runs/run-1/history/plan/2');
      vi.mocked(getHistory).mockResolvedValue(visits());
      render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });
      expect(await screen.findByText('CPU 0.2 cores')).toBeInTheDocument();
    });

    it('pushes the path of a picked attempt, and Back restores the first visit', async () => {
      const user = userEvent.setup({ delay: null });
      window.history.pushState(null, '', '/runs/run-1/history');
      vi.mocked(getHistory).mockResolvedValue(visits());
      render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });
      await user.click(await screen.findByText('Metrics'));

      await user.click(screen.getByRole('button', { name: 'plan 1' }));
      expect(window.location.pathname).toBe('/runs/run-1/history/plan/1');
      expect(screen.getByText('CPU 0.1 cores')).toBeInTheDocument();

      act(() => window.history.back());
      await waitFor(() => expect(window.location.pathname).toBe('/runs/run-1/history'));
      expect(await screen.findByText('CPU 0.3 cores')).toBeInTheDocument();
    });

    it('opens the file the file word names, and a click on another file pushes its word', async () => {
      const user = userEvent.setup({ delay: null });
      window.history.pushState(null, '', '/runs/run-1/history?file=a:one.txt');
      vi.mocked(getHistory).mockResolvedValue(visits());
      render(<HistoryScreen runKey="run-1" />, { wrapper: LiveBridgeProvider });
      await user.click(await screen.findByText('Files'));
      expect(screen.getByText('first body')).toBeInTheDocument();
      expect(screen.queryByText('second body')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'b' }));
      expect(new URLSearchParams(window.location.search).get('file')).toBe('b:two.txt');
      expect(screen.getByText('second body')).toBeInTheDocument();

      act(() => window.history.back());
      expect(await screen.findByText('first body')).toBeInTheDocument();
    });
  });
});
