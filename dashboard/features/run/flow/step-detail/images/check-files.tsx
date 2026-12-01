'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { RunCheckFileView } from '@contract/documents/run-files';
import { fileUrl } from '../../../../../components/images/file-url';
import { ImageThumbs } from '../../../../../components/images/image-thumbs';
import { useRunFiles } from './use-run-files';

const WORD: Record<RunCheckFileView['kind'], string> = { image: 'Screenshot', video: 'Video', trace: 'Trace' };

const label = (file: RunCheckFileView): string => `${WORD[file.kind]}: ${file.name}`;

/** The screenshots, videos and traces one check command kept as files of the run; nothing when it kept none. */
export function CheckFiles({
  runKey,
  revision,
  attempt,
  repo,
  command,
}: {
  runKey: string;
  revision: string;
  attempt: number;
  repo: string;
  command: string;
}): ReactElement | null {
  const files = useRunFiles(runKey, revision);
  const mine = (files?.checkFiles ?? []).filter(
    (file) => file.attempt === attempt && file.repo === repo && file.command === command,
  );
  if (mine.length === 0) {
    return null;
  }
  const ofKind = (kind: RunCheckFileView['kind']) => mine.filter((file) => file.kind === kind);
  return (
    <Box component="section" aria-label="Check files" sx={{ mt: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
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
    </Box>
  );
}
