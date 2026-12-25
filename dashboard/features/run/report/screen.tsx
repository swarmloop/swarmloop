'use client';

import type { ReactElement } from 'react';
import Link from 'next/link';
import ArrowBack from '@mui/icons-material/ArrowBack';
import OpenInNew from '@mui/icons-material/OpenInNew';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { FlowView } from '@contract/api';
import type { RunReportView } from '@contract/documents/run-files';
import { BacklogLabel } from '../../../components/ui/backlog-label';
import { fileUrl } from '../../../components/images/file-url';
import { useDocumentTitle } from '../../../lib/appearance/document-title';
import { usePhone } from '../../../lib/appearance/use-phone';
import { reportOf, runPath } from '../../../lib/view-paths';
import { useViewUrl } from '../../../lib/view-url';
import { usePanelPage } from '../../shell';
import { MissingFlow } from '../flow/run-screen/parts';
import { useRunFlow } from '../use-run-flow';
import { chosenReport } from './chosen-report';
import { ReportFrame } from './frame';

/** The run's key, with the backlog and milestone it belongs to, and the way back to the run. */
function Heading({ flow }: { flow: FlowView }): ReactElement {
  return (
    <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
        {flow.backlog ? <BacklogLabel label={flow.backlog} /> : null}
        <Box component="span" sx={{ fontFamily: 'var(--font-mono)', fontSize: 13, color: 'text.secondary' }}>
          {flow.key}
        </Box>
      </Box>
      <MuiLink
        component={Link}
        href={runPath(flow.key)}
        variant="body2"
        sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, width: 'fit-content' }}
      >
        <ArrowBack aria-hidden sx={{ fontSize: 14 }} />
        {flow.title}
      </MuiLink>
    </>
  );
}

function NoReport({ flow }: { flow: FlowView }): ReactElement {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Heading flow={flow} />
      <Typography variant="h5" component="h1">
        No report yet
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {`${flow.title} kept no report in its checks.`}
      </Typography>
      <Button component={Link} href={runPath(flow.key)} variant="outlined" sx={{ width: 'fit-content' }}>
        Open the run
      </Button>
    </Box>
  );
}

function Report({ flow, report }: { flow: FlowView; report: RunReportView }): ReactElement {
  const phone = usePhone();
  return (
    <Box
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minHeight: phone ? undefined : 'calc(100vh - 120px)' }}
    >
      <Heading flow={flow} />
      <Box
        sx={{
          display: 'flex',
          flexDirection: phone ? 'column' : 'row',
          justifyContent: 'space-between',
          alignItems: phone ? 'stretch' : 'flex-end',
          gap: 2,
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="h5" component="h1">
            Report
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            <Box component="span" sx={{ fontFamily: 'var(--font-mono)' }}>
              {report.command}
            </Box>
            {` · checks attempt ${report.attempt} · ${report.repo}`}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
          <Button variant="outlined" href={fileUrl(report.archive)} download>
            Download archive
          </Button>
          <MuiLink
            href={fileUrl(report.path)}
            target="_blank"
            rel="noopener noreferrer"
            variant="body2"
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
          >
            Open alone
            <OpenInNew aria-hidden sx={{ fontSize: 14 }} />
          </MuiLink>
        </Box>
      </Box>
      <Box sx={{ flex: 1, display: 'flex', minHeight: phone ? '80vh' : 480 }}>
        <ReportFrame report={report} />
      </Box>
    </Box>
  );
}

/**
 * A run's report on a page of its own: the one its path names, or the newest. The report is shown as its project made it,
 * in a sandboxed frame; the page adds only the way back, the archive and a link that opens the report alone.
 */
export function ReportPage({ runKey }: { runKey: string }): ReactElement {
  const { flow, error, reload } = useRunFlow(runKey);
  const { pathname } = useViewUrl();
  useDocumentTitle(flow ? `Report · ${flow.title}` : null);
  usePanelPage({ backlog: flow?.backlog?.name ?? null, task: flow?.backlog?.task ?? null });
  if (!flow) {
    return <MissingFlow error={error} reload={reload} />;
  }
  const report = chosenReport(flow.files.reports, reportOf(pathname));
  return report ? <Report flow={flow} report={report} /> : <NoReport flow={flow} />;
}
