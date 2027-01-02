import { apiUrl } from '../../lib/api';

/** The types the files route shows in the page; it sends every other file, SVG included, as a download. */
const SHOWN_IMAGE = /\.(png|jpe?g|gif|webp)$/i;

/** The address a browser opens for a file route path the server gave. */
export function fileUrl(path: string): string {
  return apiUrl(path);
}

/** Whether a file of this name is a picture the page can show: a thumbnail and a full-size view. */
export function isShownImage(name: string): boolean {
  return SHOWN_IMAGE.test(name);
}

/** One picture a person can open: the route path the server gave, the words that name it and its pair, if any. */
export interface ShownImage {
  path: string;
  label: string;
  pair?: string;
}
