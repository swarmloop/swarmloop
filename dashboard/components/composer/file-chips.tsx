'use client';

import { type ReactElement, type ReactNode, useState } from 'react';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import CloseIcon from '@mui/icons-material/Close';
import type { AttachmentRef } from '@contract/documents/attachments';
import { fileUrl, isShownImage } from '../images/file-url';
import { ImageViewer } from '../images/image-viewer';

/**
 * One chip per attached file: its name and a cross that removes it. A file with a path opens: a picture in the viewer,
 * any other file as a download.
 */
export function FileChips({
  files,
  onRemove,
}: {
  files: readonly AttachmentRef[];
  onRemove: (id: string) => void;
}): ReactElement | null {
  const [open, setOpen] = useState<AttachmentRef | null>(null);
  if (files.length === 0) {
    return null;
  }
  const opening = (file: AttachmentRef): { label: ReactNode; onClick?: () => void } => {
    if (file.path === undefined) {
      return { label: file.name };
    }
    return isShownImage(file.name)
      ? { label: file.name, onClick: () => setOpen(file) }
      : {
          label: (
            <Link href={fileUrl(file.path)} download={file.name} color="inherit" underline="none">
              {file.name}
            </Link>
          ),
        };
  };
  return (
    <Stack direction="row" gap={0.75} flexWrap="wrap" role="list" aria-label="Attached files">
      {files.map((file) => (
        <Chip
          key={file.id}
          role="listitem"
          size="small"
          variant="outlined"
          {...opening(file)}
          onDelete={() => onRemove(file.id)}
          deleteIcon={<CloseIcon titleAccess={`Remove ${file.name}`} />}
        />
      ))}
      {open?.path ? <ImageViewer image={{ path: open.path, label: open.name }} onClose={() => setOpen(null)} /> : null}
    </Stack>
  );
}
