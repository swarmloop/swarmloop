import { inOperation, onOperationEnd } from '../../../../core/runtime/operation';
import { countQueries } from '../../../../testing/query-count.spec-helpers';
import type { PipelineCheck } from '../../../../integrations/code-host/code-host';
import { DocumentRepository } from '../../../../history/documents/document.repository';
import { storedState } from '../../../../history/run-state';
import { MERGED_AT, MERGED_BY } from '../../../../testing/fakes/fake-backlog-host';
import { backlogHarness } from '../backlog.spec-helpers';

type Harness = Awaited<ReturnType<typeof backlogHarness>>;

async function withHarness(body: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await backlogHarness();
  try {
    await body(harness);
  } finally {
    await harness.scheduler().onModuleDestroy();
    await harness.db.close();
  }
}

function failed(name: string, status: PipelineCheck['status']): PipelineCheck {
  return {
    id: 1,
    name,
    app: '',
    status,
    durationMs: 1,
    url: '',
    summary: '',
    annotations: [],
    workflow: true,
    counts: true,
  };
}

/** A backlog with a task whose run is done with one request on web (iid 5). */
async function doneTask(h: Harness, options: { mergeMode?: 'green' | 'ok'; manual?: boolean } = {}) {
  h.setMain('web');
  const backlog = await h.seedBacklog('one', { mergeMode: options.mergeMode });
  const id = backlog.id as number;
  const milestone = await h.seedMilestone(id, 1);
  await h.seedTask(id, 'a', { milestoneId: milestone.id as number, runKey: 'a-1', manual: options.manual ?? false });
  await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
  return id;
}

const mergeCalls = (h: Harness) => h.fake.calls.filter((call) => call.name === 'mergeMergeRequest');

describe('BacklogMerge', () => {
  it('merges a clean request on a green main, keeps the commit and clears the note', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({
        status: 'merged',
        note: '',
        merged: { web: 'acme/web-merge-1' },
      });
      expect(mergeCalls(h)[0].args).toEqual(['acme/web', 5, 'acme/web-pr-5', { method: 'squash' }]);
    }));

  it('notes the repository it lands, so the budget of the pass counts it', () =>
    withHarness(async (h) => {
      await doneTask(h);
      const changed: string[][] = [];
      const stop = onOperationEnd((report) => {
        if (report.name === 'backlog pass') changed.push(report.changed);
      });
      try {
        await inOperation({ kind: 'pass', name: 'backlog pass' }, () => h.tick());
      } finally {
        stop();
      }
      expect(changed).toHaveLength(1);
      expect(changed[0]).toContain('web');
    }));

  /** A backlog with one task `a` whose run is done with a request on web, `iid` of it, and `repos` it publishes to. */
  const waitingBacklog = async (h: Harness, name: string, iid: number) => {
    const backlog = await h.seedBacklog(name);
    const milestone = await h.seedMilestone(backlog.id as number, 1);
    await h.seedTask(backlog.id as number, 'a', { milestoneId: milestone.id as number, runKey: `${name}-1` });
    await h.seedDoneRun(`${name}-1`, [{ repo: 'web', iid }]);
    h.fake.setGate('acme/web', iid, { draft: true });
    return backlog.id as number;
  };

  it('reads each run and delivery of the tasks that wait with no read of its own: one more backlog adds only its flag', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const counted = async () => {
        await h.tick();
        await h.tick();
        return countQueries(h.db.app, () => inOperation({ kind: 'pass', name: 'backlog pass' }, () => h.tick()));
      };
      await waitingBacklog(h, 'one', 5);
      const one = await counted();
      await waitingBacklog(h, 'two', 6);
      await waitingBacklog(h, 'three', 7);
      const three = await counted();

      // The rows of the runs are one read, the delivery lists come with the pass state, and each backlog reads its flag.
      expect(three.statements - one.statements).toBeLessThanOrEqual(2 * 2 + 6);
      expect(three.sources.filter((source) => source.includes('"delivery"'))).toEqual([]);
    }));

  it('merges nothing of a backlog that was paused while an earlier backlog merged', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const first = await waitingBacklog(h, 'one', 5);
      const second = await waitingBacklog(h, 'two', 6);
      h.fake.setGate('acme/web', 5, { draft: false });
      h.fake.setGate('acme/web', 6, { draft: false });
      // The pause lands while the first backlog's request is merged.
      const merge = h.fake.mergeMergeRequest.bind(h.fake);
      jest.spyOn(h.fake, 'mergeMergeRequest').mockImplementationOnce(async (...args) => {
        await h.setPaused('two', true);
        return merge(...args);
      });

      await h.tick();

      expect((await h.task(first, 'a')).status).toBe('merged');
      expect(mergeCalls(h)).toHaveLength(1);
      expect((await h.task(second, 'a')).status).not.toBe('merged');
    }));

  it('holds a later task of a repository behind a task that waits on its merge with nothing to say', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const backlog = await h.seedBacklog('one');
      const id = backlog.id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      // The first task is done with no merge request: once its note says so, it has nothing more to say.
      await h.seedTask(id, 'a', { milestoneId: milestone, runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.seedTask(id, 'b', { milestoneId: milestone, runKey: 'b-1' });
      await h.seedDoneRun('b-1', [{ repo: 'web', iid: 6 }]);
      h.fake.setGate('acme/web', 6, { draft: false });
      await h.tick();
      await h.tick();

      expect((await h.task(id, 'a')).note).toBe('its run is done without a merge request; needs a person');
      expect((await h.task(id, 'b')).note).toBe('waits for a to merge first');
      expect(mergeCalls(h)).toHaveLength(0);
    }));

  it('waits for a draft and for unknown mergeability', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      h.fake.setGate('acme/web', 5, { draft: true });
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('waits for its merge request to leave draft');
      h.fake.setGate('acme/web', 5, { draft: false, mergeability: 'unknown' });
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('waits for the host to tell whether it merges');
      expect(mergeCalls(h)).toHaveLength(0);
    }));

  it("asks for one rebase per main head, then hands a conflict the host still sees to the run's implement agent", () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      h.fake.setGate('acme/web', 5, { mergeability: 'behind' });
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('rebased onto swarmloop/web; waits for its new head');
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('handed its conflict to its implement agent');
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('waits for its implement agent to resolve the conflict');
      expect(h.accepts).toEqual([
        { type: 'rebase', key: 'a-1', idempotencyKey: 'backlog-rebase-a-acme/web-head-0' },
        { type: 'rebase', key: 'a-1', idempotencyKey: 'backlog-host-conflict-a-acme/web-pr-5' },
      ]);
      expect(h.payloads.get('backlog-rebase-a-acme/web-head-0')).toEqual({});
      expect(h.payloads.get('backlog-host-conflict-a-acme/web-pr-5')).toEqual({
        hostConflict: 'web merge request is behind with swarmloop/web',
      });
      h.fake.setHead('acme/web', 'acme/web-head-1');
      await h.tick();
      expect(h.accepts).toHaveLength(3);
      expect(h.accepts[2].idempotencyKey).toBe('backlog-rebase-a-acme/web-head-1');
    }));

  it('names failing checks, then pending checks, then the reviews', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      h.fake.setGate('acme/web', 5, { mergeability: 'blocked', blockedBy: 'review required' });
      h.fake.setChecks('acme/web', 5, [failed('lint', 'failed'), failed('e2e', 'running')]);
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('checks failing: lint; needs a person');
      h.fake.setChecks('acme/web', 5, [failed('e2e', 'running')]);
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('checks pending: e2e; needs a person');
      h.fake.setChecks('acme/web', 5, []);
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('reviews: review required; needs a person');
    }));

  it('waits for the owner in mode ok and for a manual task until the OK is given', () =>
    withHarness(async (h) => {
      const id = await doneTask(h, { mergeMode: 'ok' });
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('waits for your OK to merge');
      await h.backlogs.saveTask({ ...(await h.task(id, 'a')), mergeOk: true });
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged' });
    }));

  it('waits for the owner for a manual task in mode green', () =>
    withHarness(async (h) => {
      const id = await doneTask(h, { manual: true });
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('waits for your OK to merge');
      expect(mergeCalls(h)).toHaveLength(0);
    }));

  it('waits for a red main, but merges the task that fixes it', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      h.setMain('web', 'red');
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('waits for a green main of web');
      await h.backlogs.saveTask({ ...(await h.task(id, 'a')), fixesMain: 'web' });
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged' });
    }));

  it('shows a request closed without a merge, from the gate and from a run MergeWatch closed', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      h.fake.setGate('acme/web', 5, { state: 'closed' });
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('its merge request was closed without a merge');
      await h.seedTask(id, 'b', { runKey: 'b-1' });
      await h.seedDoneRun('b-1', [{ repo: 'web', iid: 6 }], { closed: { repo: 'acme/web', by: null, at: '' } });
      const before = h.fake.calls.length;
      await h.tick();
      expect((await h.task(id, 'b')).note).toBe('its merge request was closed without a merge');
      expect(h.fake.calls.slice(before).some((call) => call.args[1] === 6)).toBe(false);
    }));

  it('makes a task merged from a run MergeWatch merged, with its commits, reading only the head of its request', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      const at = '2026-11-12T10:00:00Z';
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }], {
        merged: { 'acme/web': { sha: 'abc', by: 'bob', at, url: null } },
      });
      h.fake.calls.length = 0;
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged', merged: { web: 'abc' } });
      expect(h.fake.calls.map((call) => call.name)).toEqual(['readMergeGate']);
    }));

  it('notes a done run without a merge request', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', []);
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('its run is done without a merge request; needs a person');
    }));

  it('merges a task whose run only read one of its repositories on the same pass', () =>
    withHarness(async (h) => {
      h.setMain('web');
      h.setMain('server');
      const id = (await h.seedBacklog('one', { repositories: ['web', 'server'] })).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1', repositories: ['web', 'server'] });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }], undefined, 'web published acme/web\nserver read\n');
      await h.tick();
      const task = await h.task(id, 'a');
      expect(task).toMatchObject({ status: 'merged', note: '', merged: { web: 'acme/web-merge-1' } });
      expect(task.note).not.toContain('no merge request for');
      expect(mergeCalls(h)).toHaveLength(1);
    }));

  it('shows a refused merge and a refused rebase as waits, each event written once', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      h.fake.refuseMerge('acme/web', 5, 'branch protected');
      await h.tick();
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('merge refused by the host: branch protected');
      expect(await h.backlogs.recordEvent(id, 'merge-refused:a:web:acme/web-pr-5', 'merge-refused', {})).toBe(false);
      h.fake.refuseMerge('acme/web', 5, null);
      h.fake.setGate('acme/web', 5, { mergeability: 'behind' });
      h.refuseRebase('run is busy');
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('rebase refused: run is busy');
      expect(await h.backlogs.recordEvent(id, 'rebase-refused:a:acme/web-pr-5', 'rebase-refused', {})).toBe(false);
    }));

  it("hands a merge refused as a conflict to the run's implement agent", () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      h.fake.conflictMerge('acme/web', 5, 'conflict');
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('handed its conflict to its implement agent');
      expect(h.accepts).toEqual([
        { type: 'rebase', key: 'a-1', idempotencyKey: 'backlog-host-conflict-a-acme/web-pr-5' },
      ]);
      expect(h.payloads.get('backlog-host-conflict-a-acme/web-pr-5')).toEqual({
        hostConflict: 'web merge request is conflicting with swarmloop/web',
      });
    }));

  it("waits for the next look when main's head is not read", () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      await h.seedTask(id, 'b', { runKey: 'b-1' });
      await h.seedDoneRun('b-1', [{ repo: 'web', iid: 6 }]);
      h.fake.setGate('acme/web', 6, { mergeability: 'behind' });
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged' });
      expect((await h.task(id, 'b')).note).toBe('waits for the head of swarmloop/web');
      expect(h.accepts).toEqual([]);
      await h.tick();
      expect(h.accepts).toHaveLength(1);
    }));

  it('waits with the next try when the host does not answer', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      h.fake.hostDown('2026-11-12T11:00:00Z');
      await h.tick();
      expect((await h.task(id, 'a')).note).toContain('next try at 2026-11-12T11:00:00Z');
    }));

  it('records a merge that was in flight before a restart without merging again', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      h.fake.setGate('acme/web', 5, { state: 'merged', sha: 'landed' });
      h.restart();
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged', merged: { web: 'landed' } });
      expect(mergeCalls(h)).toHaveLength(0);
    }));

  it('merges nothing of a paused backlog', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const backlog = await h.seedBacklog('one', { paused: true });
      const id = backlog.id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ merged: {} });
      expect(h.fake.calls).toEqual([]);
    }));

  it('merges nothing of a backlog paused after the pass read it', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const backlog = await h.seedBacklog('one');
      const id = backlog.id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      const read = await h.passState();
      await h.setPaused('one', true);
      await h.merge.run(read, new Map());
      expect(await h.task(id, 'a')).toMatchObject({ merged: {} });
      expect(mergeCalls(h)).toHaveLength(0);
    }));

  it('follows a task that has no milestone, and holds the next task of the repository on a pending main', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'item', { runKey: 'item-1', milestoneId: null });
      await h.seedTask(id, 'other', { runKey: 'other-1', milestoneId: null });
      await h.seedDoneRun('item-1', [{ repo: 'web', iid: 7 }]);
      await h.seedDoneRun('other-1', [{ repo: 'web', iid: 8 }]);
      await h.tick();
      expect(await h.task(id, 'item')).toMatchObject({ status: 'merged', merged: { web: 'acme/web-merge-1' } });
      expect(await h.task(id, 'other')).toMatchObject({ merged: {}, note: 'waits for a green main of web' });
    }));

  const runOf = async (h: Harness, key: string) => (await h.runs.findRun(key))!;

  it('records the outcome of the run in the pass that merges its task, with no watch pass, and tells the page', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      const told = jest.spyOn(h.runs as unknown as { notify: (key: string) => void }, 'notify');
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged', merged: { web: 'acme/web-merge-1' } });
      const run = await runOf(h, 'a-1');
      expect(storedState(run).outcome).toBe('merged');
      expect(JSON.parse(run.mergeOutcome as string)).toEqual({
        merged: {
          'acme/web': {
            sha: 'acme/web-merge-1',
            by: MERGED_BY,
            at: MERGED_AT,
            url: 'https://backlog.example/acme/web/commit/acme/web-merge-1',
          },
        },
      });
      expect(told).toHaveBeenCalledWith('a-1', expect.arrayContaining(['mergeOutcome']), expect.anything());
    }));

  it('reads a task over two repositories as merged only after the second one', () =>
    withHarness(async (h) => {
      h.setMain('web');
      h.setMain('server');
      const id = (await h.seedBacklog('one', { repositories: ['web', 'server'] })).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1', repositories: ['web', 'server'] });
      await h.seedDoneRun('a-1', [
        { repo: 'web', iid: 5 },
        { repo: 'server', iid: 6 },
      ]);
      h.fake.setGate('acme/server', 6, { draft: true });
      await h.tick();
      expect(storedState(await runOf(h, 'a-1')).outcome).toBeNull();
      h.fake.setGate('acme/server', 6, { draft: false });
      await h.tick();
      const run = await runOf(h, 'a-1');
      expect(storedState(run).outcome).toBe('merged');
      expect(Object.keys(JSON.parse(run.mergeOutcome as string).merged)).toEqual(['acme/web', 'acme/server']);
    }));

  it('merges the task and leaves its run to the merge watch when the host does not answer after the merge', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      jest.spyOn(h.fake, 'mergeRequestState').mockRejectedValue(new Error('host down'));
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged', note: '' });
      expect(storedState(await runOf(h, 'a-1')).outcome).toBeNull();
    }));

  it('ends with run and task merged when the server stops after the run write and before the task save', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      jest.spyOn(h.backlogs, 'saveTask').mockRejectedValueOnce(new Error('stopped'));
      await h.tick();
      const written = (await runOf(h, 'a-1')).mergeOutcome;
      expect(storedState(await runOf(h, 'a-1')).outcome).toBe('merged');
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged', merged: { web: 'acme/web-merge-1' } });
      expect((await runOf(h, 'a-1')).mergeOutcome).toBe(written);
    }));

  it('writes the outcome of a run whose request the host merged before the task was saved, once', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      h.fake.setGate('acme/web', 5, { state: 'merged', sha: 'acme/web-merge-9' });
      await h.tick();
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged', merged: { web: 'acme/web-merge-9' } });
      expect(mergeCalls(h)).toHaveLength(0);
      expect(JSON.parse((await runOf(h, 'a-1')).mergeOutcome as string).merged['acme/web'].sha).toBe(
        'acme/web-merge-9',
      );
    }));

  it('merges a task over two repositories in one repository and then the other', () =>
    withHarness(async (h) => {
      h.setMain('web');
      h.setMain('server');
      const id = (await h.seedBacklog('one', { repositories: ['web', 'server'] })).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1', repositories: ['web', 'server'] });
      await h.seedDoneRun('a-1', [
        { repo: 'web', iid: 5 },
        { repo: 'server', iid: 6 },
      ]);
      h.fake.setGate('acme/server', 6, { draft: true });
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({
        status: 'green',
        merged: { web: 'acme/web-merge-1' },
        note: 'waits for its merge request to leave draft',
      });
      h.fake.setGate('acme/server', 6, { draft: false });
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({
        status: 'merged',
        merged: { web: 'acme/web-merge-1', server: 'acme/server-merge-1' },
        note: '',
      });
      expect(mergeCalls(h)).toHaveLength(2);
    }));

  it('holds a later done task behind an earlier task of the same repository that waits for the OK', () =>
    withHarness(async (h) => {
      h.setMain('web');
      h.setMain('server');
      const id = (await h.seedBacklog('one', { mergeMode: 'ok', repositories: ['web', 'server'] })).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedTask(id, 'x', { runKey: 'x-1', repositories: ['server'] });
      await h.seedTask(id, 'b', { runKey: 'b-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      await h.seedDoneRun('x-1', [{ repo: 'server', iid: 6 }]);
      await h.seedDoneRun('b-1', [{ repo: 'web', iid: 7 }]);
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('waits for your OK to merge');
      expect((await h.task(id, 'b')).note).toBe('waits for a to merge first');
      expect(h.fake.calls.some((call) => call.args[1] === 7)).toBe(false);
      expect((await h.task(id, 'x')).note).toBe('waits for your OK to merge');
    }));

  it('holds a later done task of the repository behind an earlier one that has no merge request', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedTask(id, 'b', { runKey: 'b-1' });
      await h.seedDoneRun('a-1', []);
      await h.seedDoneRun('b-1', [{ repo: 'web', iid: 7 }]);
      await h.tick();
      expect((await h.task(id, 'a')).note).toBe('its run is done without a merge request; needs a person');
      expect(await h.task(id, 'b')).toMatchObject({ merged: {}, note: 'waits for a to merge first' });
      expect(mergeCalls(h)).toHaveLength(0);
    }));

  it('holds a later done task behind an earlier one whose merge requests are all missing in its repositories', () =>
    withHarness(async (h) => {
      h.setMain('web');
      h.setMain('server');
      const id = (await h.seedBacklog('one', { repositories: ['web', 'server'] })).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1', repositories: ['web', 'server'] });
      await h.seedTask(id, 'b', { runKey: 'b-1', repositories: ['server'] });
      await h.seedDoneRun('a-1', []);
      await h.seedDoneRun('b-1', [{ repo: 'server', iid: 7 }]);
      await h.tick();
      expect(await h.task(id, 'b')).toMatchObject({ merged: {}, note: 'waits for a to merge first' });
      expect(mergeCalls(h)).toHaveLength(0);
    }));

  it('holds a later done task behind an earlier one whose pass ended on an outage', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedTask(id, 'b', { runKey: 'b-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      await h.seedDoneRun('b-1', [{ repo: 'web', iid: 7 }]);
      h.fake.hostDown('2026-11-12T11:00:00Z');
      await h.tick();
      expect((await h.task(id, 'a')).note).toContain('next try at 2026-11-12T11:00:00Z');
      expect((await h.task(id, 'b')).note).toBe('waits for a to merge first');
    }));

  it('does not hold a done task behind an earlier task whose run is not done', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedTask(id, 'b', { runKey: 'b-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      await h.moveRun('a-1', { status: 'running' });
      await h.seedDoneRun('b-1', [{ repo: 'web', iid: 7 }]);
      await h.tick();
      expect(await h.task(id, 'b')).toMatchObject({ status: 'merged', merged: { web: 'acme/web-merge-1' } });
    }));

  it('stores the merged files before it records the task as merged, on a merge and on an adopt', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      await h.seedTask(id, 'c', { runKey: 'c-1' });
      await h.seedDoneRun('c-1', [{ repo: 'web', iid: 9 }], {
        merged: { 'acme/web': { sha: 'abc', by: 'bob', at: '2026-11-12T10:00:00Z', url: null } },
      });
      const seen: Record<string, string | null> = {};
      const record = h.backlogs.recordEvent.bind(h.backlogs);
      jest.spyOn(h.backlogs, 'recordEvent').mockImplementation(async (backlogId, key, kind, facts) => {
        if (kind === 'task-merged')
          seen[key] = await h.db.app.get(DocumentRepository).latestBody(`${key.slice(12)}-1`, 'merged_files');
        return record(backlogId, key, kind, facts);
      });
      const filesAt = (key: string) => h.db.app.get(DocumentRepository).latestBody(key, 'merged_files');
      const atSave = new Map<string, string | null>();
      const save = h.backlogs.saveTask.bind(h.backlogs);
      jest.spyOn(h.backlogs, 'saveTask').mockImplementation(async (task) => {
        if (task.status === 'merged' && task.runKey) atSave.set(`task:${task.runKey}`, await filesAt(task.runKey));
        return save(task);
      });
      const release = h.runs.releaseUnmerged.bind(h.runs);
      jest.spyOn(h.runs, 'releaseUnmerged').mockImplementation(async (run, change) => {
        atSave.set(`run:${run.key}`, await filesAt(run.key));
        return release(run, change);
      });
      await h.tick();
      expect(atSave.get('run:a-1')).not.toBeNull();
      expect(atSave.get('task:a-1')).not.toBeNull();
      expect(atSave.get('task:c-1')).not.toBeNull();
      expect(seen['task-merged:a']).not.toBeNull();
      expect(seen['task-merged:c']).not.toBeNull();
      expect(Object.keys(seen)).toHaveLength(2);
    }));

  it('stores the merged files of a task whose first repository merged in an earlier pass', () =>
    withHarness(async (h) => {
      h.setMain('web');
      h.setMain('server');
      const id = (await h.seedBacklog('one', { repositories: ['web', 'server'] })).id as number;
      await h.seedTask(id, 'a', {
        runKey: 'a-1',
        repositories: ['web', 'server'],
        merged: { web: 'acme/web-merge-1' },
      });
      await h.seedDoneRun('a-1', [
        { repo: 'web', iid: 5 },
        { repo: 'server', iid: 6 },
      ]);
      h.fake.setGate('acme/web', 5, { state: 'merged', sha: 'acme/web-merge-1' });
      let stored: string | null = null;
      const record = h.backlogs.recordEvent.bind(h.backlogs);
      jest.spyOn(h.backlogs, 'recordEvent').mockImplementation(async (backlogId, key, kind, facts) => {
        if (kind === 'task-merged') stored = await h.db.app.get(DocumentRepository).latestBody('a-1', 'merged_files');
        return record(backlogId, key, kind, facts);
      });
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged' });
      expect(stored).not.toBeNull();
    }));

  it('marks a task merged when every repository its run publishes was merged before and it only read the other', () =>
    withHarness(async (h) => {
      h.setMain('web');
      h.setMain('server');
      const id = (await h.seedBacklog('one', { repositories: ['web', 'server'] })).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1', repositories: ['web', 'server'], merged: { web: 'kept' } });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }], undefined, 'web published acme/web\nserver read\n');
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged', note: '', merged: { web: 'kept' } });
      expect(await h.backlogs.recordEvent(id, 'task-merged:a', 'task-merged', {})).toBe(false);
      expect(mergeCalls(h)).toHaveLength(0);
    }));

  it('merges only the written repository of a run whose other repository was marked read only after publishing', () =>
    withHarness(async (h) => {
      h.setMain('web');
      h.setMain('server');
      const id = (await h.seedBacklog('one', { repositories: ['web', 'server'] })).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1', repositories: ['web', 'server'] });
      await h.seedDoneRun('a-1', [
        { repo: 'web', iid: 5 },
        { repo: 'server', iid: 6 },
      ]);
      await h.setReadOnly('one', ['server']);
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged', note: '', merged: { web: 'acme/web-merge-1' } });
      expect(mergeCalls(h).map((call) => call.args[0])).toEqual(['acme/web']);
    }));

  it('leaves the open request of a repository marked read only after publishing unmerged, and merges nothing', () =>
    withHarness(async (h) => {
      const id = await doneTask(h);
      await h.setReadOnly('one', ['web']);
      await h.tick();
      expect(await h.task(id, 'a')).toMatchObject({ status: 'merged', note: '', merged: {} });
      expect(mergeCalls(h)).toHaveLength(0);
    }));
});
