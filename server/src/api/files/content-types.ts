import { extname } from 'path';

/** How one file is sent: its content type, and whether the browser may show it in the page. */
interface FileKind {
  type: string;
  inline: boolean;
}

const IMAGES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
};

/**
 * The content type of a file by its extension. Raster images and videos are shown in the page; every other file, a zip and SVG included
 * because it can carry scripts, is a download.
 */
export function fileKind(name: string): FileKind {
  const type = IMAGES[extname(name).toLowerCase()];
  return type ? { type, inline: true } : { type: 'application/octet-stream', inline: false };
}
