'use client';

import { type ReactElement, useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { fileUrl, type ShownImage } from './file-url';

/** The series as small thumbnails, one button each to jump to it; the open one is marked and kept in view. */
export function SeriesStrip({
  images,
  index,
  onSelect,
}: {
  images: readonly ShownImage[];
  index: number;
  onSelect: (index: number) => void;
}): ReactElement {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [index]);
  return (
    <Box
      component="ul"
      aria-label="Pictures of the series"
      sx={{ display: 'flex', gap: 1, m: 0, p: 0.5, listStyle: 'none', overflowX: 'auto', minWidth: 0, flex: 1 }}
    >
      {images.map((image, at) => (
        <Box component="li" key={image.path} sx={{ flex: 'none' }}>
          <ButtonBase
            ref={at === index ? current : undefined}
            onClick={() => onSelect(at)}
            aria-label={`Show ${image.label}`}
            aria-current={at === index ? 'true' : undefined}
            sx={{
              display: 'block',
              width: 48,
              height: 64,
              border: 2,
              borderColor: at === index ? 'primary.main' : 'divider',
              borderRadius: 1,
              overflow: 'hidden',
            }}
          >
            <Box
              component="img"
              src={fileUrl(image.path)}
              alt=""
              sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top' }}
            />
          </ButtonBase>
        </Box>
      ))}
    </Box>
  );
}
