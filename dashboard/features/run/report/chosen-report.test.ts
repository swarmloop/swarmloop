import { describe, expect, it } from 'vitest';
import type { RunReportView } from '@contract/documents/run-files';
import { chosenReport } from './chosen-report';

const report = (attempt: number, index: number, repo = 'web'): RunReportView => ({
  attempt,
  repo,
  index,
  command: `check ${index}`,
  path: `/files/run-1/images/check-files/${attempt}/${repo}/${index}/index.html`,
  archive: `/runs/run-1/check-files/${attempt}/${repo}/${index}/archive`,
});

// The server lists the newest attempt first.
const reports = [report(2, 1), report(2, 0), report(1, 0, 'api')];

describe('chosenReport', () => {
  it('takes the first listed report for the newest', () => {
    expect(chosenReport(reports, 'newest')).toBe(reports[0]);
  });

  it('takes the report of the attempt, repository and check a path names', () => {
    expect(chosenReport(reports, { attempt: 1, repo: 'api', index: 0 })).toBe(reports[2]);
  });

  it('takes none for a report the run does not hold, a malformed path or a run without reports', () => {
    expect(chosenReport(reports, { attempt: 3, repo: 'web', index: 0 })).toBeNull();
    expect(chosenReport(reports, null)).toBeNull();
    expect(chosenReport([], 'newest')).toBeNull();
  });
});
