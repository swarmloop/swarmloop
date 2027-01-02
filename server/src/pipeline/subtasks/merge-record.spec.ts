import type { RunEntity } from '../../history/entities';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { renderMergeRequest } from '../../steps/merge-request/record';
import { MergeOutcomeRecord } from '../../steps/shared/publishing/merge-outcome';
import { ReportRefresh } from '../../steps/shared/reports/report-refresh';
import { RunNames } from '../../steps/shared/reports/run-names';
import { RunReport } from '../../steps/shared/reports/run-report';
import { SubtaskMergeRecord } from './merge-record';

const PARTS = {
  line: 'The field ships.',
  done: ['x'],
  worthALook: [],
  notes: { requirements: 'a', quality: 'b', regressions: 'c', security: 'd', performance: 'e' },
  risk: 'low',
  riskReason: 'small',
};
const MR_URL = 'https://gitlab.example/group/demo/-/merge_requests/9';
const REQUEST = { project: 'group/demo', iid: 9, url: MR_URL };
const MERGED_AT = '2026-11-16T10:25:00.000Z';

function setup({ refreshThrows = false, hostDown = false, outcome = null as string | null } = {}) {
  const parent = {
    id: 1,
    key: 'parent',
    createdAt: '2026-11-16T10:00:00.000Z',
    updatedAt: '2026-11-16T10:30:00.000Z',
    doneAt: null,
    status: 'waiting',
    spentUsd: 0,
    targetPath: '/tmp/none',
    codeHost: 'gitlab',
  } as unknown as RunEntity;
  const child = {
    id: 2,
    key: 'child',
    parentRunId: 1,
    taskId: 't1',
    status: 'done',
    doneAt: '2026-11-16T10:20:00.000Z',
    updatedAt: '2026-11-16T10:20:00.000Z',
    spentUsd: 0,
    codeHost: 'gitlab',
    mergeOutcome: outcome,
  } as unknown as RunEntity;
  const documents: Record<string, string> = {
    requirements: JSON.stringify({ prompt: 'Ship the field\n', tickets: [] }),
    subtasks: JSON.stringify([{ id: 't1', title: 'Add the field', status: 'running' }]),
    review_report_result: JSON.stringify(PARTS),
    merge_request: renderMergeRequest([
      { ...REQUEST, draft: true, summary: '<!-- swarmloop:report -->\nold\n<!-- /swarmloop:report -->' },
    ]),
    delivery: 'demo published group/demo\n',
  };
  const writes: unknown[] = [];
  const runs = {
    findById: async () => child,
    findRun: async () => parent,
    childRuns: async () => [child],
    childLines: async () => [child],
    releaseUnmerged: async (_run: RunEntity, change: { merge: unknown }) => {
      writes.push(change);
      child.mergeOutcome = JSON.stringify(change.merge);
      return true;
    },
  };
  const docs = {
    latestBody: async (_key: string, kind: string) => documents[kind] ?? null,
    listDocuments: async () => [{ stepStatId: 0, kind: 'subtasks', body: documents.subtasks }],
    documentsOfKinds: async () => [],
    putDocument: async (_run: RunEntity, kind: string, body: string) => {
      documents[kind] = body;
    },
  };
  const none = { listStats: async () => [], activePhases: async () => ['ci'], list: async () => [] };
  const report = new RunReport(
    docs as never,
    none as never,
    none as never,
    none as never,
    runs as never,
    new FakeClock(),
  );
  const update = jest.fn(async () => undefined);
  const host = {
    findMergeRequest: async () => ({
      record: { ...REQUEST, summary: '<!-- swarmloop:report -->\nold\n<!-- /swarmloop:report -->', draft: true },
    }),
    updateMergeRequest: update,
  };
  const refresh = refreshThrows
    ? ({ refresh: () => Promise.reject(new Error('host down')) } as unknown as ReportRefresh)
    : new ReportRefresh(
        runs as never,
        docs as never,
        report,
        { hostFor: async () => host } as never,
        new RunNames({ documents: docs } as never),
      );
  const lookup = {
    state: async () => {
      if (hostDown) throw new Error('host down');
      return { state: 'merged', sha: 'abc123', by: 'ada', at: MERGED_AT };
    },
  };
  const outcomes = new MergeOutcomeRecord(runs as never, docs as never, lookup as never);
  const record = new SubtaskMergeRecord(runs as never, docs as never, outcomes, refresh);
  const requests = [{ repo: 'demo', ...REQUEST }];
  return { record, parent, child, update, writes, requests };
}

describe('SubtaskMergeRecord', () => {
  it('records who merged, the host time and the commit link of a merged part by host project', async () => {
    const { record, parent, child, requests } = setup();
    await record.recordMerged(parent, child, { requests, readOnly: [] });
    expect(JSON.parse(child.mergeOutcome as string)).toEqual({
      merged: {
        'group/demo': {
          sha: 'abc123',
          by: 'ada',
          at: MERGED_AT,
          url: 'https://gitlab.example/group/demo/-/commit/abc123',
        },
      },
    });
  });

  it('records a part whose every request is in a read-only repository with nothing merged', async () => {
    const { record, parent, child, requests } = setup();
    await record.recordMerged(parent, child, { requests, readOnly: ['demo'] });
    expect(JSON.parse(child.mergeOutcome as string)).toEqual({ merged: {} });
  });

  it('writes nothing for a part that has an outcome, so a rerun after a stop writes it once', async () => {
    const { record, parent, child, requests, writes } = setup();
    await record.recordMerged(parent, child, { requests, readOnly: [] });
    await record.recordMerged(parent, child, { requests, readOnly: [] });
    expect(writes).toHaveLength(1);
  });

  it('writes nothing and fails nothing when the host does not answer, and still refreshes the report', async () => {
    const { record, parent, child, requests, writes, update } = setup({ hostDown: true });
    await expect(record.recordMerged(parent, child, { requests, readOnly: [] })).resolves.toBeUndefined();
    expect(writes).toEqual([]);
    expect(update).toHaveBeenCalled();
  });

  it("re-renders the parent's merge request body with the new Tasks count when a task merges", async () => {
    const { record, parent, child, update, requests } = setup();
    await record.recordMerged(parent, child, { requests, readOnly: [] });
    const body = (update.mock.calls[0] as unknown as [string, number, string])[2];
    expect(body).toContain('| Tasks |');
    expect(body).toContain('1/1 merged');
    expect(body).toContain('- Add the field: merged, 0');
  });

  it('finishes when the refresh fails', async () => {
    const { record, parent, child, requests } = setup({ refreshThrows: true });
    await expect(record.recordMerged(parent, child, { requests, readOnly: [] })).resolves.toBeUndefined();
  });
});
