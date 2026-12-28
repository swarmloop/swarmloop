import type { RunEntity } from '../../../history/entities';
import { FetchFailed, MergeConflict } from '../../../core/errors/swarmloop-error';
import { MergeLanding, type LandingItem, type LandingQueue } from './merge-landing';
import type { MergedFilesRecord } from './merged-files-record';
import type { RepositoryHost } from '../git-work/repository-host';
import type { RunNames } from '../reports/run-names';

type Gate = Awaited<ReturnType<RepositoryHost['gate']>>;

/** The names of a run that learned no git rules: the landing reads them once per item. */
function namesWithoutRules(): RunNames {
  return { learnedRules: async () => [] } as unknown as RunNames;
}

function gate(overrides: Partial<Gate> = {}): Gate {
  return {
    state: 'open',
    sha: null,
    draft: false,
    head: 'h1',
    mergeability: 'clean',
    blockedBy: null,
    failing: [],
    pending: [],
    ...overrides,
  };
}

function setup(gates: Record<string, Gate>, mergeError?: Error, names: RunNames = namesWithoutRules()) {
  const log: string[] = [];
  const mergedWith: unknown[] = [];
  const host = {
    gate: async (_run: unknown, request: { project: string }) => gates[request.project],
    requestHead: async (_run: unknown, request: { repo: string }) => `host-head-of-${request.repo}`,
    merge: async (_run: unknown, repo: string, _title: string, _request: unknown, head: string, learned: unknown) => {
      log.push(`merge ${repo} ${head}`);
      mergedWith.push(learned);
      if (mergeError) throw mergeError;
      return `sha-${repo}`;
    },
  } as unknown as RepositoryHost;
  const files = {
    record: async (_run: RunEntity, repos: string[], headOf: (repo: string) => Promise<string>) => {
      const heads = await Promise.all(repos.map(async (repo) => `${repo}@${await headOf(repo)}`));
      log.push(`record ${heads.join(',')}`);
    },
  } as unknown as MergedFilesRecord;
  const queue: LandingQueue = {
    target: () => ({ kind: 'branch' }),
    rebase: async (request) => ({ sent: true, note: `rebased ${request.repo}` }),
    refused: async (request, _head, message) => void log.push(`refused ${request.repo}: ${message}`),
    landed: async (repo, sha) => void log.push(`landed ${repo} ${sha}`),
  };
  const item = (repos: string[], overrides: Partial<LandingItem> = {}): LandingItem => ({
    hostRun: { id: 1, key: 'T1', codeHost: 'fake', startedBy: 'ada', parentRunId: null, taskId: null, title: null },
    run: { key: 'T1' } as RunEntity,
    title: 'Task one',
    requests: repos.map((repo) => ({ repo, project: repo, iid: 1, branch: `swarmloop/${repo}` })),
    merged: {},
    queue,
    ...overrides,
  });
  return { landing: new MergeLanding(host, files, names), item, log, queue, mergedWith };
}

describe('MergeLanding', () => {
  it('names the merge title with the learned rules of the host run, the parent of a subtask, not of the subtask', async () => {
    const parentRule = { rules: { branch: 'parent/{slug}' }, was: {} };
    const names = {
      learnedRules: async (run: { id: number }) => (run.id === 1 ? [parentRule] : []),
    } as unknown as RunNames;
    const { landing, item, mergedWith } = setup({ web: gate() }, undefined, names);

    await landing.land(item(['web'], { run: { id: 2, key: 'T1' } as RunEntity }));

    expect(mergedWith).toEqual([[parentRule]]);
  });

  it('reads no learned rules for an item whose request holds before any merge', async () => {
    const names = {
      learnedRules: async () => {
        throw new Error('the rules were read');
      },
    } as unknown as RunNames;
    const { landing, item } = setup({ web: gate({ draft: true }) }, undefined, names);

    await expect(landing.land(item(['web']))).resolves.toMatchObject({ kind: 'held', holds: [{ kind: 'wait' }] });
  });

  it('merges a clean gate with its head as guard and records the files up to that head before it returns merged', async () => {
    const { landing, item, log } = setup({ web: gate() });

    await expect(landing.land(item(['web']))).resolves.toEqual({ kind: 'merged', merged: { web: 'sha-web' } });

    expect(log).toEqual(['merge web h1', 'landed web sha-web', 'record web@h1']);
  });

  it('takes the sha of a request the host already merged, with no merge call', async () => {
    const { landing, item, log } = setup({ web: gate({ state: 'merged', sha: 's9' }) });

    await expect(landing.land(item(['web']))).resolves.toEqual({ kind: 'merged', merged: { web: 's9' } });

    expect(log).toEqual(['landed web s9', 'record web@h1']);
  });

  it('holds a behind request as rebased and does not land the next request of the item', async () => {
    const { landing, item, log } = setup({ web: gate({ mergeability: 'behind' }), api: gate() });

    const result = await landing.land(item(['web', 'api']));

    expect(result).toEqual({
      kind: 'held',
      merged: {},
      holds: [{ repo: 'web', kind: 'rebased', note: 'rebased web' }],
    });
    expect(log).toEqual([]);
  });

  it('holds a rebase that was not sent as a wait with its note', async () => {
    const { landing, item, queue } = setup({ web: gate({ mergeability: 'behind' }) });
    const refusing = { ...queue, rebase: async () => ({ sent: false, note: 'rebase refused: no' }) };

    const result = await landing.land(item(['web'], { queue: refusing }));

    expect(result).toMatchObject({ kind: 'held', holds: [{ repo: 'web', kind: 'wait', note: 'rebase refused: no' }] });
  });

  it('asks for a rebase when the merge conflicts', async () => {
    const { landing, item } = setup({ web: gate() }, new MergeConflict('conflict'));

    const result = await landing.land(item(['web']));

    expect(result).toMatchObject({ kind: 'held', holds: [{ repo: 'web', kind: 'rebased' }] });
  });

  it('holds a merge the host refused as refused, after telling the queue', async () => {
    const { landing, item, log } = setup({ web: gate() }, new FetchFailed('protected branch'));

    const result = await landing.land(item(['web']));

    expect(result).toMatchObject({
      kind: 'held',
      holds: [{ repo: 'web', kind: 'refused', note: 'merge refused by the host: protected branch' }],
    });
    expect(log).toEqual(['merge web h1', 'refused web: protected branch']);
  });

  it('holds a draft request as a wait and still lands the second request of the item', async () => {
    const { landing, item } = setup({ web: gate({ draft: true }), api: gate() });

    const result = await landing.land(item(['web', 'api']));

    expect(result).toEqual({
      kind: 'held',
      merged: { api: 'sha-api' },
      holds: [{ repo: 'web', kind: 'wait', note: 'waits for its merge request to leave draft' }],
    });
  });

  it('holds failing checks as a person', async () => {
    const { landing, item } = setup({ web: gate({ failing: ['lint'] }) });

    const result = await landing.land(item(['web']));

    expect(result).toMatchObject({
      kind: 'held',
      holds: [{ kind: 'person', note: 'checks failing: lint; needs a person' }],
    });
  });

  it('skips the repositories already merged', async () => {
    const { landing, item, log } = setup({ web: gate() });

    await expect(landing.land(item(['web'], { merged: { web: 'old' } }))).resolves.toEqual({
      kind: 'merged',
      merged: { web: 'old' },
    });
    expect(log).toEqual(['record web@host-head-of-web']);
  });

  it('adopts a merge by recording its files up to the head the host reports for its request', async () => {
    const { landing, item, log } = setup({});

    await landing.adopt({ key: 'T1' } as RunEntity, { web: 's1' }, item(['web']).requests);

    expect(log).toEqual(['record web@host-head-of-web']);
  });

  it('rejects the head of a repository that has no request to read it from', async () => {
    const { landing, log } = setup({});

    await expect(landing.adopt({ key: 'T1' } as RunEntity, { web: 's1' }, [])).rejects.toThrow(
      'no merge request of T1 in web',
    );
    expect(log).toEqual([]);
  });
});
