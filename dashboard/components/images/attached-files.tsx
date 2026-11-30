'use client';

import type { ReactElement } from 'react';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { AttachmentRef } from '@contract/documents/attachments';
import { fileUrl, isShownImage } from './file-url';
import { ImageThumbs } from './image-thumbs';

/**
 * The files sent with something: a picture with a path opens full size, any other file with a path is a download
 * link, and a file without a path is its name as plain text.
 */
export function AttachedFiles({ files }: { files: readonly AttachmentRef[] }): ReactElement | null {
  if (files.length === 0) {
    return null;
  }
  const pictures = files.flatMap((file) =>
    file.path !== undefined && isShownImage(file.name) ? [{ path: file.path, label: file.name }] : [],
  );
  const others = files.filter((file) => file.path === undefined || !isShownImage(file.name));
  return (
    <Stack gap={0.5} sx={{ mt: 0.5, minWidth: 0 }}>
      <ImageThumbs images={pictures} />
      {others.map((file) =>
        file.path === undefined ? (
          <Typography key={file.id} variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {file.name}
          </Typography>
        ) : (
          <Link
            key={file.id}
            href={fileUrl(file.path)}
            download={file.name}
            variant="caption"
            sx={{ overflowWrap: 'anywhere' }}
          >
            {file.name}
          </Link>
        ),
      )}
    </Stack>
  );
}
