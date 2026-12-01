import type { CodeHost } from '../../../integrations/code-host/code-host';
import type { StepContext } from '../../step-core';
import { ARTIFACTS } from '../../contract/artifacts';
import { renderMergeRequest } from '../../merge-request/record';
import { flakyBlock, recordFlaky, type FlakyFinding } from './flaky-recorder';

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
  blocks: jest.Mock;
  update: jest.Mock;
  hostFor: jest.Mock;
}

function setup(initial: Record<string, string> = {}, blocking = false): Setup {
  const stored = new Map(Object.entries(initial));
  const record = jest.fn(async () => undefined);
  const blocks = jest.fn(async () => blocking);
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
  return { ctx, stored, record, blocks, update, hostFor };
}

function run(setupResult: Setup, found: FlakyFinding[]) {
  const { ctx, record, blocks, hostFor } = setupResult;
  return recordFlaky({ flaky: { record, blocks } as never }, ctx, found, hostFor);
}

describe('recordFlaky', () => {
  it('records a finding in flaky_tests and in the flaky document', async () => {
    const s = setup();
    expect(await run(s, [FINDING])).toBeNull();
    expect(s.record).toHaveBeenCalledWith({
      runId: 'K-1',
      ...FINDING,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(s.stored.get(ARTIFACTS.flaky.kind)).toBe('flaky: unit');
  });

  it('does not record a known test twice, nor a test repeated in one call', async () => {
    const known = setup({ [ARTIFACTS.flaky.kind]: 'flaky: unit' });
    expect(await run(known, [FINDING])).toBeNull();
    expect(known.record).not.toHaveBeenCalled();
    const repeated = setup();
    await run(repeated, [FINDING, FINDING]);
    expect(repeated.record).toHaveBeenCalledTimes(1);
  });

  it('returns the TEST_FLAKY stop for a test that blocks', async () => {
    const result = await run(setup({}, true), [FINDING]);
    expect(result).toEqual(flakyBlock(setup().ctx.opened, 'unit'));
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
