'use client';

import { type ReactElement, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { fileUrl } from './file-url';
import { ImageViewer, type ShownImage } from './image-viewer';

/** Thumbnails of pictures, each named in words; a click opens the picture at full size. Keyed by path. */
export function ImageThumbs({ images }: { images: readonly ShownImage[] }): ReactElement | null {
  const [open, setOpen] = useState<ShownImage | null>(null);
  if (images.length === 0) {
    return null;
  }
  return (
    <>
      <Box component="ul" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, m: 0, p: 0, listStyle: 'none' }}>
        {images.map((image) => (
          <Box component="li" key={image.path} sx={{ width: 160, minWidth: 0 }}>
            <ButtonBase
              onClick={() => setOpen(image)}
              aria-label={image.label}
              sx={{ display: 'block', width: '100%', textAlign: 'left' }}
            >
              <Box
                component="img"
                src={fileUrl(image.path)}
                alt=""
                loading="lazy"
                sx={{
                  display: 'block',
                  width: '100%',
                  height: 100,
                  objectFit: 'cover',
                  objectPosition: 'top',
                  border: 1,
                  borderColor: 'divider',
                  borderRadius: 1,
                }}
              />
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                {image.label}
              </Typography>
            </ButtonBase>
          </Box>
        ))}
      </Box>
      {open ? <ImageViewer image={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}
