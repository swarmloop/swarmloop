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
 * What a check keeps beside its pictures. A report is made of these, so they open in the browser. HTML is safe here because
 * every file the server sends carries a sandbox policy (REPORT_POLICY): its script runs in an origin of its own and reaches no address out.
 */
const KEPT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
};

/**
 * The content type of a file by its extension. Raster images and videos are shown in the page, and so are the pages, data and
 * text a check kept in the run's images folder; every other file, a zip and SVG included because it can carry scripts, is a download.
 * An attachment of those kinds stays a download.
 */
export function fileKind(name: string, folder: 'attachments' | 'images' = 'attachments'): FileKind {
  const extension = extname(name).toLowerCase();
  const type = IMAGES[extension] ?? (folder === 'images' ? KEPT[extension] : undefined);
  return type ? { type, inline: true } : { type: 'application/octet-stream', inline: false };
}
