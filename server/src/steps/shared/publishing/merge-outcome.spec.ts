import type { RunEntity } from '../../../history/entities';
import { MergeOutcomeRecord, type OutcomeFacts } from './merge-outcome';

const URL = 'https://github.example/acme/web/pull/5';
const facts = (extra: Partial<OutcomeFacts> = {}): OutcomeFacts => ({
  records: [{ project: 'acme/web', iid: 5, url: URL }],
  delivery: 'web published acme/web\n',
  readOnly: [],
  ...extra,
});

function setup(answer: () => Promise<unknown>) {
  const run = {
    id: 1,
    key: 'r-1',
    status: 'done',
    doneAt: '2026-05-01T09:00:00.000Z',
    codeHost: 'github',
    mergeOutcome: null,
  } as RunEntity;
  const released: unknown[] = [];
  const runs = {
    findById: async () => run,
    releaseUnmerged: async (_run: RunEntity, change: { merge: unknown }) => {
      released.push(change);
      run.mergeOutcome = JSON.stringify(change.merge);
      return true;
    },
  };
  const documents = { documentsOfKinds: async () => [] };
  const record = new MergeOutcomeRecord(runs as never, documents as never, { state: answer } as never);
  return { record, run, released };
}

const merged = async () => ({ state: 'merged', sha: 'abc', by: 'ada', at: '2026-05-01T10:00:00.000Z' });

describe('MergeOutcomeRecord.record', () => {
  it('writes the commit, who merged, the host time and the commit url, by host project', async () => {
    const { record, run } = setup(merged);
    await record.record(run, async () => facts());
    expect(JSON.parse(run.mergeOutcome as string)).toEqual({
      merged: {
        'acme/web': {
          sha: 'abc',
          by: 'ada',
          at: '2026-05-01T10:00:00.000Z',
          url: 'https://github.example/acme/web/commit/abc',
        },
      },
    });
  });

  it('writes nothing while a request is open, a repository is still publishing or a request closed unmerged', async () => {
    for (const [answer, extra] of [
      [async () => ({ state: 'open' }), {}],
      [merged, { delivery: 'web publishing\n' }],
      [async () => ({ state: 'closed', by: null, at: '' }), {}],
    ] as const) {
      const { record, run, released } = setup(answer);
      await record.record(run, async () => facts(extra));
      expect(released).toEqual([]);
    }
  });

  it('fails nothing and writes nothing when the host or the facts cannot be read', async () => {
    const down = setup(async () => {
      throw new Error('host down');
    });
    await expect(down.record.record(down.run, async () => facts())).resolves.toBeUndefined();
    const broken = setup(merged);
    await expect(
      broken.record.record(broken.run, async () => {
        throw new Error('no documents');
      }),
    ).resolves.toBeUndefined();
    expect(down.released).toEqual([]);
    expect(broken.released).toEqual([]);
  });

  it('writes once: a run with an outcome is not read again', async () => {
    const { record, run, released } = setup(merged);
    await record.record(run, async () => facts());
    await record.record(run, async () => facts());
    expect(released).toHaveLength(1);
  });
});
