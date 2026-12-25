'use client';

import type { ReactElement } from 'react';
import NextLink from 'next/link';
import DescriptionOutlined from '@mui/icons-material/DescriptionOutlined';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { RunCheckFileView, RunFilesView, RunReportView } from '@contract/documents/run-files';
import { reportPath } from '../../../../../lib/view-paths';
import { fileUrl } from '../../../../../components/images/file-url';
import { ImageThumbs } from '../../../../../components/images/image-thumbs';

const WORD: Record<RunCheckFileView['kind'], string> = {
  image: 'Screenshot',
  video: 'Video',
  trace: 'Trace',
  page: 'Page',
  data: 'Data',
  text: 'Text',
};

const label = (file: RunCheckFileView): string => `${WORD[file.kind]}: ${file.name}`;

/** The line of a kept report: what it holds, a link that opens it on its own page, and its folder as one archive. */
function ReportLine({
  runKey,
  report,
  fileCount,
}: {
  runKey: string;
  report: RunReportView;
  fileCount: number;
}): ReactElement {
  const more = fileCount - 1;
  return (
    <Box
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        columnGap: 1.5,
        rowGap: 0.5,
        px: 2,
        py: 1,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', columnGap: 1.5, flex: '1 1 auto', minWidth: 0 }}>
        <DescriptionOutlined aria-hidden sx={{ fontSize: 20, color: 'text.secondary' }} />
        <Typography variant="body2" component="span" sx={{ fontWeight: 600 }}>
          Report
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {more === 0 ? 'index.html only' : `index.html and ${more} more ${more === 1 ? 'file' : 'files'}`}
        </Typography>
      </Box>
      <Box sx={{ display: 'flex', columnGap: 2, flexShrink: 0 }}>
        <Link component={NextLink} href={reportPath(runKey, report)} variant="body2">
          Open report →
        </Link>
        <Link href={fileUrl(report.archive)} download variant="body2">
          Download archive
        </Link>
      </Box>
    </Box>
  );
}

/**
 * What one check command kept as files of the run: its report first when its folder is one, then screenshots, videos and
 * traces; the pages, data and text of a check without a report are links that open in a tab. Nothing when it kept none.
 */
export function CheckFiles({
  files,
  runKey,
  attempt,
  repo,
  command,
}: {
  files: RunFilesView;
  runKey: string;
  attempt: number;
  repo: string;
  command: string;
}): ReactElement | null {
  const mine = files.checkFiles.filter(
    (file) => file.attempt === attempt && file.repo === repo && file.command === command,
  );
  if (mine.length === 0) {
    return null;
  }
  const ofKind = (kind: RunCheckFileView['kind']) => mine.filter((file) => file.kind === kind);
  const report = files.reports.find(
    (item) => item.attempt === attempt && item.repo === repo && item.command === command,
  );
  const others = report ? [] : mine.filter((file) => ['page', 'data', 'text'].includes(file.kind));
  return (
    <Box component="section" aria-label="Check files" sx={{ mt: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
      {report ? <ReportLine runKey={runKey} report={report} fileCount={mine.length} /> : null}
      <ImageThumbs images={ofKind('image').map((file) => ({ path: file.path, label: label(file) }))} />
      {ofKind('video').map((file) => (
        <Box key={file.path}>
          <Box component="video" controls src={fileUrl(file.path)} sx={{ display: 'block', maxWidth: '100%' }} />
          <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {label(file)}
          </Typography>
        </Box>
      ))}
      {ofKind('trace').map((file) => (
        <Link
          key={file.path}
          href={fileUrl(file.path)}
          download={file.name}
          variant="caption"
          sx={{ overflowWrap: 'anywhere' }}
        >
          {label(file)}
        </Link>
      ))}
      {others.map((file) => (
        <Link
          key={file.path}
          href={fileUrl(file.path)}
          target="_blank"
          rel="noreferrer"
          variant="caption"
          sx={{ overflowWrap: 'anywhere' }}
        >
          {label(file)}
        </Link>
      ))}
    </Box>
  );
}
