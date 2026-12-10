import type { BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import type { CodeHost } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import { renderMergeRequest } from '../../merge-request/record';
import { FlakyRecorder, type FlakyFinding } from './flaky-recorder';

const FINDING: FlakyFinding = {
  project: 'group/demo',
  test: 'unit',
  ref: 'feature/x',
  seed: '7',
  failedLog: 'failed',
  passedLog: 'passed',
};

interface Setup {
  ctx: StepContext;
  stored: Map<string, string>;
  record: jest.Mock;
  recordEvent: jest.Mock;
  update: jest.Mock;
  hostFor: jest.Mock;
  recorder: FlakyRecorder;
}

/** `task` is the task the run belongs to; null is a run outside a backlog. */
function setup(initial: Record<string, string> = {}, task: Partial<BacklogTaskRecord> | null = null): Setup {
  const stored = new Map(Object.entries(initial));
  const record = jest.fn(async () => undefined);
  const recordEvent = jest.fn(async () => true);
  const findTaskOfRun = jest.fn(async () => task);
  const update = jest.fn(async () => ({ httpCalls: [] }));
  const hostFor = jest.fn(async () => ({ updateMergeRequest: update }) as unknown as CodeHost);
  const ctx = {
    opened: { startedAt: '10:00', run: { key: 'K-1', prompt: null } },
    calls: [],
    clock: { iso: () => '2026-01-01T00:00:00.000Z' },
    reread: async (artifact: { kind: string }) => stored.get(artifact.kind) ?? null,
    write: async (artifact: { kind: string }, value: string) => {
      stored.set(artifact.kind, value);
    },
  } as unknown as StepContext;
  const recorder = new FlakyRecorder({ record } as never, { findTaskOfRun, recordEvent } as never);
  return { ctx, stored, record, recordEvent, update, hostFor, recorder };
}

function run(s: Setup, found: FlakyFinding[]): Promise<void> {
  return s.recorder.record(s.ctx, found, s.hostFor);
}

describe('FlakyRecorder', () => {
  it('records a finding in flaky_tests and in the flaky document', async () => {
    const s = setup();
    await run(s, [FINDING]);
    expect(s.record).toHaveBeenCalledWith({
      runId: 'K-1',
      ...FINDING,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(s.stored.get(ARTIFACTS.flaky.kind)).toBe('flaky: unit');
  });

  it('does not record a known test twice, nor a test repeated in one call', async () => {
    const known = setup({ [ARTIFACTS.flaky.kind]: 'flaky: unit' }, { backlogId: 4 });
    await run(known, [FINDING]);
    expect(known.record).not.toHaveBeenCalled();
    const repeated = setup();
    await run(repeated, [FINDING, FINDING]);
    expect(repeated.record).toHaveBeenCalledTimes(1);
  });

  it('sends one flaky-check event to the backlog of a backlog run, naming the project, check and run, and keeps the logs out of it', async () => {
    const s = setup({}, { backlogId: 4 });
    await run(s, [FINDING]);
    expect(s.recordEvent).toHaveBeenCalledTimes(1);
    expect(s.recordEvent).toHaveBeenCalledWith(4, 'flaky-check:K-1:group/demo:unit', 'flaky-check', {
      project: 'group/demo',
      check: 'unit',
      runKey: 'K-1',
      fixesFlaky: 'group/demo: unit',
    });
  });

  it('sends no second event for a test it already recorded on the run', async () => {
    const s = setup({}, { backlogId: 4 });
    await run(s, [FINDING]);
    await run(s, [FINDING]);
    expect(s.record).toHaveBeenCalledTimes(1);
    expect(s.recordEvent).toHaveBeenCalledTimes(1);
  });

  it('a run outside a backlog records the finding, the document and the merge request lines and sends no event', async () => {
    const body = renderMergeRequest([
      { project: 'group/demo', iid: 1, url: 'https://host/mr/1', draft: false, summary: 'Ships it.' },
    ]);
    const s = setup({ [ARTIFACTS.mergeRequest.kind]: body });
    await run(s, [FINDING]);
    expect(s.record).toHaveBeenCalledTimes(1);
    expect(s.stored.get(ARTIFACTS.flaky.kind)).toBe('flaky: unit');
    expect(s.update).toHaveBeenCalledWith('group/demo', 1, 'Ships it.\n\nflaky: unit');
    expect(s.recordEvent).not.toHaveBeenCalled();
  });

  it('sends the event even when the host fails on the merge request update', async () => {
    const body = renderMergeRequest([
      { project: 'group/demo', iid: 1, url: 'https://host/mr/1', draft: false, summary: 'Ships it.' },
    ]);
    const s = setup({ [ARTIFACTS.mergeRequest.kind]: body }, { backlogId: 4 });
    s.update.mockRejectedValueOnce(new Error('host is down'));
    await expect(run(s, [FINDING])).rejects.toThrow('host is down');
    expect(s.recordEvent).toHaveBeenCalledTimes(1);
  });

  it('does not ask for the host without a stored merge request', async () => {
    const s = setup();
    await run(s, [FINDING]);
    expect(s.hostFor).not.toHaveBeenCalled();
  });

  it('updates the merge request description when one is stored', async () => {
    const body = renderMergeRequest([
      { project: 'group/demo', iid: 1, url: 'https://host/mr/1', draft: false, summary: 'Ships it.' },
    ]);
    const s = setup({ [ARTIFACTS.mergeRequest.kind]: body });
    await run(s, [FINDING]);
    expect(s.update).toHaveBeenCalledWith('group/demo', 1, 'Ships it.\n\nflaky: unit');
  });
});
