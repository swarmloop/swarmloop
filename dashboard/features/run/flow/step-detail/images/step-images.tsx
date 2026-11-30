'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { AttachedFiles } from '../../../../../components/images/attached-files';
import { ImageThumbs } from '../../../../../components/images/image-thumbs';
import { stepFiles } from './by-step';
import { useRunFiles } from './use-run-files';

/** The pictures and files of the run that belong to this step; nothing when it has none. */
export function StepImages({
  runKey,
  step,
  revision,
}: {
  runKey: string;
  step: string;
  revision: string;
}): ReactElement | null {
  const files = useRunFiles(runKey, revision);
  if (files === null) {
    return null;
  }
  const { groups, downloads } = stepFiles(files, step);
  if (groups.length === 0 && downloads.length === 0) {
    return null;
  }
  return (
    <Box component="section" aria-label="Images" sx={{ mt: 2, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {groups.map((group) => (
        <Box key={group.heading}>
          <Typography variant="subtitle2" component="h4" sx={{ mb: 0.5 }}>
            {group.heading}
          </Typography>
          <ImageThumbs images={group.images} />
        </Box>
      ))}
      {downloads.length > 0 ? (
        <Box>
          <Typography variant="subtitle2" component="h4">
            Files sent with the task
          </Typography>
          <AttachedFiles files={downloads} />
        </Box>
      ) : null}
    </Box>
  );
}
