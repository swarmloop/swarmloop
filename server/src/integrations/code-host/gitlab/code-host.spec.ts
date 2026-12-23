import { instantBackoff } from '../../instant-backoff.spec-helpers';
import { FetchFailed, MergeConflict } from '../../../core/errors/swarmloop-error';
import { TOKEN, mockFetch, opened, service } from './code-host.spec-helpers';

describe('gitlab host', () => {
  const original = global.fetch;

  beforeEach(() => {
    instantBackoff();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = original;
  });

  it('confirms conflicts only for the requested MR head and ignores unknown mergeability', async () => {
    const mr = { iid: 12, source_branch: 'feature/task', sha: 'abc', state: 'opened', has_conflicts: true };
    const ref = { project: 'group/demo', ref: 'feature/task', sha: 'abc' };
    const seen = mockFetch([[mr], mr]);
    expect((await service().diagnoseMissingPipeline(ref)).code).toBe('merge-conflict');
    expect(seen[0]?.url).toContain('with_merge_status_recheck=true');
    mockFetch([[mr], { ...mr, sha: 'new' }]);
    expect((await service().diagnoseMissingPipeline(ref)).code).toBeUndefined();
    mockFetch([[mr], { ...mr, has_conflicts: false, detailed_merge_status: 'checking' }]);
    expect((await service().diagnoseMissingPipeline(ref)).code).toBeUndefined();
    mockFetch([[mr], { ...mr, state: 'closed' }]);
    expect((await service().diagnoseMissingPipeline(ref)).code).toBe('closed');
  });

  it("creates the merge request's pipeline to start CI that never started", async () => {
    const seen = mockFetch([opened(), { id: 3 }, { id: 7 }]);
    await service().startPipeline(
      { project: 'group/demo', ref: 'feature/PROJ-1-ship', sha: 'abc' },
      'CI did not start',
    );
    expect(seen.map((call) => call.method)).toEqual(['GET', 'POST', 'POST']);
    expect(seen[1]?.url).toBe('https://gitlab.example/api/v4/projects/group%2Fdemo/merge_requests/12/notes');
    expect(JSON.parse(seen[1]?.body ?? '{}')).toEqual({ body: 'CI did not start' });
    expect(seen[2]?.url).toBe('https://gitlab.example/api/v4/projects/group%2Fdemo/merge_requests/12/pipelines');
  });

  it('creates no pipeline when no merge request is open for the ref', async () => {
    const seen = mockFetch([[]]);
    await service().startPipeline({ project: 'group/demo', ref: 'feature/PROJ-1-ship', sha: 'abc' }, 'why');
    expect(seen.map((call) => call.method)).toEqual(['GET']);
  });

  it('returns an open merge request and does not create another', async () => {
    const seen = mockFetch([opened()]);
    const result = await service().findMergeRequest({ project: 'group/demo', source: 'feature/PROJ-1-ship' });
    expect(result.record).toEqual({
      project: 'group/demo',
      iid: 12,
      url: 'https://gitlab.example/group/demo/-/merge_requests/12',
      summary: 'Already open.',
      draft: false,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe('GET');
    expect(seen[0]?.url).toContain('/api/v4/projects/group%2Fdemo/merge_requests');
    expect(seen[0]?.url).toContain('source_branch=feature%2FPROJ-1-ship');
  });

  it('creates a merge request when none is open', async () => {
    const seen = mockFetch([
      {
        iid: 12,
        web_url: 'https://gitlab.example/group/demo/-/merge_requests/12',
        description: 'Ships the field.',
      },
    ]);
    const result = await service().openMergeRequest({
      project: 'group/demo',
      source: 'feature/PROJ-1-ship',
      target: 'main',
      title: 'Ship the field',
      summary: 'Ships the field.',
      draft: true,
    });
    expect(result.record.iid).toBe(12);
    expect(seen[0]?.method).toBe('POST');
    const body = JSON.parse(seen[0]?.body ?? '{}') as {
      source_branch: string;
      target_branch: string;
      description: string;
    };
    expect(body).toEqual({
      source_branch: 'feature/PROJ-1-ship',
      target_branch: 'main',
      title: 'Draft: Ship the field',
      description: 'Ships the field.',
    });
    expect(seen[0]?.headers['PRIVATE-TOKEN']).toBe(TOKEN);
    expect(seen[0]?.url).not.toContain(TOKEN);
    expect(seen[0]?.body).not.toContain(TOKEN);
  });

  it('replaces the description of an open merge request', async () => {
    const seen = mockFetch([opened()]);
    await service().updateMergeRequest('group/demo', 12, 'Ships the field.');
    expect(seen[0]?.method).toBe('PUT');
    expect(seen[0]?.url).toContain('/merge_requests/12');
    expect(JSON.parse(seen[0]?.body ?? '{}')).toEqual({ description: 'Ships the field.' });
  });

  it('ignores an open merge request for another branch', async () => {
    mockFetch([opened('feature/other')]);
    const result = await service().findMergeRequest({ project: 'group/demo', source: 'feature/PROJ-1-ship' });
    expect(result.record).toBeNull();
  });

  it('fails a merge request the host refuses with 422 with its message', async () => {
    mockFetch([{ message: 'Source branch is invalid' }], [422]);
    await expect(
      service().openMergeRequest({
        project: 'group/demo',
        source: 'feature/PROJ-1-ship',
        target: 'main',
        title: 'Ship the field',
        summary: 'Ships the field.',
        draft: false,
      }),
    ).rejects.toThrow('Source branch is invalid');
  });

  it('reuses the merge request when create reports a conflict', async () => {
    const seen = mockFetch([{ message: 'conflict' }, opened()], [409, 200]);
    const result = await service().openMergeRequest({
      project: 'group/demo',
      source: 'feature/PROJ-1-ship',
      target: 'main',
      title: 'Ship the field',
      summary: 'Ships the field.',
      draft: true,
    });
    expect(result.record.iid).toBe(12);
    expect(result.record.summary).toBe('Ships the field.');
    expect(seen.map((item) => item.method)).toEqual(['POST', 'GET', 'PUT']);
  });

  it('reads a job trace as plain text without storing the token', async () => {
    const seen = mockFetch(['unit failed\n']);
    const result = await service().readJobTrace('group/demo', 7);
    expect(result.trace).toBe('unit failed\n');
    expect(seen[0]?.url).toContain('/jobs/7/trace');
    expect(seen[0]?.headers.Accept).toBe('text/plain');
    expect(seen[0]?.url).not.toContain(TOKEN);
  });

  it('builds a gitlab https push url from ssh origin', () => {
    const host = service({ GITLAB_BASE_URL: 'https://gitlab.example', GITLAB_TOKEN: 'tok' });
    expect(host.pushUrl('git@gitlab.example:group/demo.git')).toBe('https://oauth2:tok@gitlab.example/group/demo.git');
    expect(host.pushUrl('/tmp/demo.git')).toBeNull();
  });

  it('names a missing token and does not call gitlab', async () => {
    const fetched: string[] = [];
    global.fetch = (async (url: string) => {
      fetched.push(String(url));
    }) as unknown as typeof fetch;
    await expect(
      service({ GITLAB_TOKEN: '' }).findMergeRequest({ project: 'group/demo', source: 'feature/x' }),
    ).rejects.toThrow(/GITLAB_TOKEN is missing/);
    expect(fetched).toEqual([]);
  });

  it('names a rejected token and keeps its status', async () => {
    mockFetch([], 401);
    try {
      await service().findMergeRequest({ project: 'group/demo', source: 'feature/x' });
      throw new Error('expected rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(FetchFailed);
      expect((error as Error).message).toBe('GITLAB_TOKEN was rejected');
      expect((error as FetchFailed).status).toBe(401);
    }
  });

  it('reads the current user with one GET', async () => {
    const seen = mockFetch([{ id: 1 }]);
    await service().readCurrentUser();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe('GET');
    expect(seen[0]?.url).toBe('https://gitlab.example/api/v4/user');
    expect(seen[0]?.headers['PRIVATE-TOKEN']).toBe(TOKEN);
  });

  it('names a rejected token when the current user is refused', async () => {
    mockFetch([{}], 401);
    await expect(service().readCurrentUser()).rejects.toThrow('was rejected');
  });

  describe('merging', () => {
    it('squash-merges a merge request and returns the squash commit', async () => {
      const seen = mockFetch([{ state: 'merged', squash_commit_sha: 'abc123', merge_commit_sha: null }]);
      const result = await service().mergeMergeRequest('group/demo', 12);
      expect(result.sha).toBe('abc123');
      expect(seen[0]?.method).toBe('PUT');
      expect(seen[0]?.url).toBe('https://gitlab.example/api/v4/projects/group%2Fdemo/merge_requests/12/merge');
      expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ squash: true });
    });

    it('refuses a conflicting merge request with a MergeConflict', async () => {
      mockFetch([{ message: 'Branch cannot be merged' }], 406);
      await expect(service().mergeMergeRequest('group/demo', 12)).rejects.toBeInstanceOf(MergeConflict);
    });

    it('keeps the message of any other refusal and does not call it a conflict', async () => {
      mockFetch([{ message: '405 Method Not Allowed' }], 405);
      const error: unknown = await service()
        .mergeMergeRequest('group/demo', 12)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(FetchFailed);
      expect(error).not.toBeInstanceOf(MergeConflict);
      expect((error as Error).message).toBe('405 Method Not Allowed');
      mockFetch([{ message: '403 Forbidden' }], 403);
      await expect(service().mergeMergeRequest('group/demo', 12)).rejects.toThrow('403 Forbidden');
    });

    it('reads whether a merge request is merged, with its commit, and whether it conflicts', async () => {
      mockFetch([{ state: 'merged', merge_commit_sha: 'abc123' }]);
      expect(await service().readMergeRequest('group/demo', 12)).toMatchObject({
        state: 'merged',
        sha: 'abc123',
        conflicts: false,
      });
      mockFetch([{ state: 'opened', has_conflicts: true }]);
      expect(await service().readMergeRequest('group/demo', 12)).toMatchObject({
        state: 'open',
        sha: null,
        conflicts: true,
      });
    });

    it('reads who merged a merge request and when, and who closed one that was not merged', async () => {
      mockFetch([
        {
          state: 'merged',
          merge_commit_sha: 'abc123',
          merged_by: { username: 'ada' },
          merged_at: '2026-05-01T10:00:00Z',
        },
      ]);
      expect(await service().mergeRequestState('group/demo', 12)).toMatchObject({
        state: 'merged',
        sha: 'abc123',
        by: 'ada',
        at: '2026-05-01T10:00:00Z',
      });
      mockFetch([{ state: 'opened' }]);
      expect(await service().mergeRequestState('group/demo', 12)).toMatchObject({ state: 'open' });
      mockFetch([{ state: 'closed', closed_by: { username: 'grace' }, closed_at: '2026-05-02T08:00:00Z' }]);
      expect(await service().mergeRequestState('group/demo', 12)).toMatchObject({
        state: 'closed',
        by: 'grace',
        at: '2026-05-02T08:00:00Z',
      });
      mockFetch([{ message: 'boom' }], 500);
      await expect(service().mergeRequestState('group/demo', 12)).rejects.toThrow();
    });

    it('closes an open merge request and leaves a merged one alone', async () => {
      const seen = mockFetch([{ state: 'opened' }, {}]);
      await service().closeMergeRequest('group/demo', 12);
      expect(seen.map((call) => call.method)).toEqual(['GET', 'PUT']);
      expect(JSON.parse(seen[1]?.body ?? '')).toEqual({ state_event: 'close' });
      const merged = mockFetch([{ state: 'merged' }]);
      await service().closeMergeRequest('group/demo', 12);
      expect(merged).toHaveLength(1);
    });

    it('deletes a branch, and takes a branch that is already gone as deleted', async () => {
      const seen = mockFetch([null], 204);
      await service().deleteBranch('group/demo', 'feature/PROJ-1-ship');
      expect(seen[0]?.method).toBe('DELETE');
      expect(seen[0]?.url).toBe(
        'https://gitlab.example/api/v4/projects/group%2Fdemo/repository/branches/feature%2FPROJ-1-ship',
      );
      mockFetch([{ message: '404 Branch Not Found' }], 404);
      await expect(service().deleteBranch('group/demo', 'feature/PROJ-1-ship')).resolves.toBeUndefined();
    });
  });
});
