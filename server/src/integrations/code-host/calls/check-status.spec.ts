import type { PipelineCheck } from '../code-host';
import { newestPerWorkflow, snapshotOf } from './check-status';

interface Row {
  id: number;
  workflow: string;
  number: number;
}

const workflowOf = (row: Row): string => row.workflow;
const numberOf = (row: Row): number => row.number;

describe('newestPerWorkflow', () => {
  it('keeps the highest number of each workflow, in the order of the rows', () => {
    const rows = [
      { id: 1, workflow: 'ci', number: 3 },
      { id: 2, workflow: 'lint', number: 1 },
      { id: 3, workflow: 'ci', number: 2 },
      { id: 4, workflow: 'lint', number: 2 },
    ];
    expect(newestPerWorkflow(rows, workflowOf, numberOf).map((row) => row.id)).toEqual([1, 4]);
  });

  it('keeps a newer row that comes after an older one', () => {
    const rows = [
      { id: 1, workflow: 'ci', number: 1 },
      { id: 2, workflow: 'ci', number: 2 },
    ];
    expect(newestPerWorkflow(rows, workflowOf, numberOf)).toEqual([rows[1]]);
  });

  it('returns a single row unchanged', () => {
    const rows = [{ id: 1, workflow: 'ci', number: 1 }];
    expect(newestPerWorkflow(rows, workflowOf, numberOf)).toEqual(rows);
  });
});

describe('snapshotOf', () => {
  const app: PipelineCheck = {
    id: 5,
    name: 'scan',
    app: 'scanner',
    status: 'failed',
    durationMs: 0,
    url: '',
    summary: '',
    annotations: [],
    workflow: false,
    counts: false,
  };
  const green = { id: 1, status: 'success', url: '', jobs: [] };

  it('leaves the status alone for a failed check that does not count', () => {
    expect(snapshotOf([green], [app])?.status).toBe('success');
  });

  it('makes the status failed for the same check when it counts', () => {
    expect(snapshotOf([green], [{ ...app, counts: true }])?.status).toBe('failed');
  });
});
