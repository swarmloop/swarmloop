'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import { REPORT_SANDBOX, type RunReportView } from '@contract/documents/run-files';
import { fileUrl } from '../../../components/images/file-url';

/**
 * A report in a frame of its own. The sandbox has no `allow-same-origin`, so the report's script runs in an origin of its own: it
 * reaches neither the dashboard, its login nor its API. The page draws nothing around the report but the frame's border.
 */
export function ReportFrame({ report }: { report: RunReportView }): ReactElement {
  return (
    <Box
      component="iframe"
      title={`Report of ${report.command}`}
      src={fileUrl(report.path)}
      sandbox={REPORT_SANDBOX}
      referrerPolicy="no-referrer"
      sx={{
        display: 'block',
        flex: 1,
        minWidth: 0,
        minHeight: 480,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        bgcolor: 'background.paper',
      }}
    />
  );
}
