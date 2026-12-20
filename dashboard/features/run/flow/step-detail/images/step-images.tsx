'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { AttachedFiles } from '../../../../../components/images/attached-files';
import { ImageThumbs } from '../../../../../components/images/image-thumbs';
import type { RunFilesView } from '@contract/documents/run-files';
import { stepFiles } from './by-step';

/** The pictures and files of the run that belong to this step; nothing when it has none. */
export function StepImages({ files, step }: { files: RunFilesView; step: string }): ReactElement | null {
  const { groups, downloads } = stepFiles(files, step);
  if (groups.length === 0 && downloads.length === 0) {
    return null;
  }
  return (
    <Box
      component="section"
      aria-label="Images"
      sx={{ mt: 2, display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: 3, rowGap: 1 }}
    >
      {groups.map((group) => (
        <Box key={group.heading}>
          <Typography variant="caption" color="text.secondary" component="h4" sx={{ display: 'block', mb: 0.5 }}>
            {group.heading}
          </Typography>
          <ImageThumbs images={group.images} />
        </Box>
      ))}
      {downloads.length > 0 ? (
        <Box>
          <Typography variant="caption" color="text.secondary" component="h4" sx={{ display: 'block', mb: 0.5 }}>
            Files sent with the task
          </Typography>
          <AttachedFiles files={downloads} />
        </Box>
      ) : null}
    </Box>
  );
}
