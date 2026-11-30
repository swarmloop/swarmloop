'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import { fileUrl } from './file-url';

/** One picture a person can open: the route path the server gave and the words that name it. */
export interface ShownImage {
  path: string;
  label: string;
}

/** A picture at full size in a dialog, with its words as the title. */
export function ImageViewer({ image, onClose }: { image: ShownImage; onClose: () => void }): ReactElement {
  return (
    <Dialog open onClose={onClose} maxWidth="xl" aria-labelledby="image-viewer-title">
      <DialogTitle id="image-viewer-title">{image.label}</DialogTitle>
      <DialogContent>
        <Box component="img" src={fileUrl(image.path)} alt={image.label} sx={{ display: 'block', maxWidth: '100%' }} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
