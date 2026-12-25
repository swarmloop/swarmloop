import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { REPORT_SANDBOX, type RunReportView } from '@contract/documents/run-files';
import { ReportFrame } from './frame';

const report: RunReportView = {
  attempt: 4,
  repo: 'swarmloop',
  index: 2,
  command: 'npm run test:browser',
  path: '/files/run-1/images/check-files/4/swarmloop/2/index.html',
  archive: '/runs/run-1/check-files/4/swarmloop/2/archive',
};

describe('ReportFrame', () => {
  it("sandboxes the frame with REPORT_SANDBOX and no allow-same-origin, at the report's file URL", () => {
    render(<ReportFrame report={report} />);

    const frame = screen.getByTitle('Report of npm run test:browser');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame).toHaveAttribute('src', '/swarmloop-api/files/run-1/images/check-files/4/swarmloop/2/index.html');
    expect(frame.getAttribute('sandbox')).toBe(REPORT_SANDBOX);
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
  });
});
