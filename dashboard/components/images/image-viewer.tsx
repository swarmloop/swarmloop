'use client';

import {
  type KeyboardEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import CloseIcon from '@mui/icons-material/Close';
import NavigateBeforeIcon from '@mui/icons-material/NavigateBefore';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
import type { AttachmentRef } from '@contract/documents/attachments';
import { fileUrl, isShownImage, type ShownImage } from './file-url';
import { SeriesStrip } from './series-strip';
import { useSwipe } from './use-swipe';

/** The pictures among some files, in order: a file with a path and a picture's name, shown as `label`, else `name`. */
export function shownImages(files: readonly AttachmentRef[]): ShownImage[] {
  return files.flatMap((file) =>
    file.path !== undefined && isShownImage(file.name)
      ? [{ path: file.path, label: file.label ?? file.name, ...(file.pair === undefined ? {} : { pair: file.pair }) }]
      : [],
  );
}

const NO_MOTION = {
  '@media (prefers-reduced-motion: reduce)': {
    '& *, & *::before, & *::after': { transition: 'none !important', animation: 'none !important' },
  },
};

/** Whether content is left below what the scroll area shows. */
function moreBelow(area: HTMLElement): boolean {
  return area.scrollHeight - area.scrollTop - area.clientHeight > 1;
}

/**
 * The pictures of a series in a window of their own, open at `index`: each fits the width, is never enlarged past its
 * own size and scrolls down inside. It pages by buttons, arrow keys, a swipe and a strip of thumbnails, and keeps the
 * scroll place between two pictures with the same `pair`.
 */
export function ImageViewer({
  images,
  index: opened,
  onClose,
}: {
  images: readonly ShownImage[];
  index: number;
  onClose: () => void;
}): ReactElement | null {
  // The open picture is kept by its path, so a series that changes while it is open never swaps it for another.
  const [openPath, setOpenPath] = useState(images[opened]?.path);
  const found = images.findIndex((one) => one.path === openPath);
  const index = found >= 0 ? found : Math.min(opened, images.length - 1);
  const [whole, setWhole] = useState(false);
  const [more, setMore] = useState(false);
  const [opener] = useState(() => document.activeElement);
  const area = useRef<HTMLDivElement | null>(null);
  const place = useRef(0);
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const series = images.length > 1;
  const image = images[index];

  const watcher = useRef<ResizeObserver | null>(null);
  useEffect(
    () => () => {
      if (opener instanceof HTMLElement) {
        opener.focus();
      }
    },
    [opener],
  );
  const measure = useCallback(() => {
    if (area.current) {
      setMore(moreBelow(area.current));
    }
  }, []);
  // The area appears once the dialog's portal has mounted, so its size is watched from the moment it attaches.
  const areaRef = useCallback(
    (node: HTMLDivElement | null) => {
      watcher.current?.disconnect();
      watcher.current = null;
      area.current = node;
      if (!node) {
        return;
      }
      node.focus({ preventScroll: true });
      if (typeof ResizeObserver !== 'undefined') {
        watcher.current = new ResizeObserver(measure);
        watcher.current.observe(node);
      }
    },
    [measure],
  );
  useLayoutEffect(measure, [measure, image, whole]);
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || (active instanceof HTMLButtonElement && active.disabled)) {
      area.current?.focus({ preventScroll: true });
    }
  }, [index]);

  const go = (next: number): void => {
    const target = images[next];
    if (!image || !target || next === index) {
      return;
    }
    place.current = image.pair !== undefined && image.pair === target.pair ? (area.current?.scrollTop ?? 0) : 0;
    setOpenPath(target.path);
  };
  const swipe = useSwipe((direction) => go(index + direction));
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!series || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    if (event.key === 'ArrowLeft') {
      go(index - 1);
    } else if (event.key === 'ArrowRight') {
      go(index + 1);
    }
  };
  const loaded = (): void => {
    if (area.current) {
      area.current.scrollTop = place.current;
    }
    measure();
  };

  if (!image) {
    return null;
  }
  return (
    <Dialog
      open
      fullScreen
      onClose={onClose}
      onKeyDown={onKeyDown}
      disableAutoFocus
      transitionDuration={reduced ? 0 : undefined}
      aria-labelledby="image-viewer-title"
      sx={NO_MOTION}
    >
      <Box
        sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, py: 1, borderBottom: 1, borderColor: 'divider' }}
      >
        <Typography id="image-viewer-title" variant="subtitle1" component="h2" sx={{ flex: 1, minWidth: 0 }}>
          {image.label}
        </Typography>
        {series ? (
          <Typography variant="body2" sx={{ fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
            {`${index + 1} of ${images.length}`}
          </Typography>
        ) : null}
        <Button size="small" onClick={() => setWhole((value) => !value)}>
          {whole ? 'Full width' : 'Whole picture'}
        </Button>
        <IconButton aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </IconButton>
      </Box>
      <Box sx={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex' }}>
        <Box
          ref={areaRef}
          role="region"
          aria-label="Picture"
          tabIndex={0}
          onScroll={measure}
          {...swipe}
          sx={{
            flex: 1,
            minWidth: 0,
            overflow: 'auto',
            touchAction: 'pan-y pinch-zoom',
            display: whole ? 'flex' : 'block',
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <Box
            key={image.path}
            component="img"
            src={fileUrl(image.path)}
            alt={image.label}
            onLoad={loaded}
            sx={{
              display: 'block',
              maxWidth: '100%',
              height: 'auto',
              mx: 'auto',
              ...(whole ? { maxHeight: '100%', objectFit: 'contain' } : {}),
            }}
          />
        </Box>
        {more ? (
          <Box
            sx={{
              position: 'absolute',
              bottom: 8,
              left: '50%',
              transform: 'translateX(-50%)',
              pointerEvents: 'none',
              display: 'flex',
              alignItems: 'center',
              gap: 0.5,
              px: 1.5,
              py: 0.5,
              borderRadius: 4,
              border: 1,
              borderColor: 'divider',
              bgcolor: 'background.paper',
              color: 'text.secondary',
            }}
          >
            <ArrowDownwardIcon fontSize="small" />
            <Typography variant="caption">More below</Typography>
          </Box>
        ) : null}
      </Box>
      {series ? (
        <Box
          sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1, py: 0.5, borderTop: 1, borderColor: 'divider' }}
        >
          <IconButton aria-label="Previous picture" disabled={index === 0} onClick={() => go(index - 1)}>
            <NavigateBeforeIcon />
          </IconButton>
          <SeriesStrip images={images} index={index} onSelect={go} />
          <IconButton aria-label="Next picture" disabled={index === images.length - 1} onClick={() => go(index + 1)}>
            <NavigateNextIcon />
          </IconButton>
        </Box>
      ) : null}
    </Dialog>
  );
}
