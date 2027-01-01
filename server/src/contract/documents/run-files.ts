import type { AttachmentRef } from './attachments';

/** The width below which the dashboard uses its phone layout; a narrower picture or window is a phone. */
export const PHONE_BELOW_PX = 900;

/** What a picture of a run is: a reference the person attached, a drawing the plan drew, or a screenshot of a page. */
export type RunImageKind = 'reference' | 'drawing' | 'screenshot';

/** The browser colour scheme a picture is drawn in. */
export type ColorScheme = 'light' | 'dark';

/** One picture of a run, with the route that serves it. */
export interface RunImageView {
  /** The step that made it: `plan`, `implement` or `checks`. */
  step: string;
  /** The visit or attempt number, as text. */
  round: string;
  kind: RunImageKind;
  screen: string;
  width: number;
  height: number;
  /** The colour scheme the picture is drawn in. */
  scheme: ColorScheme;
  path: string;
}

/** What a file a check kept is: a picture, a video, a trace, a page, data or text, told by its extension. @public */
export type RunCheckFileKind = 'image' | 'video' | 'trace' | 'page' | 'data' | 'text';

/** One file a check kept from its artifacts folder, with the route that serves it. */
export interface RunCheckFileView {
  attempt: number;
  repo: string;
  /** The index of the check that wrote it, among the commands of its repository. */
  index: number;
  /** The command of the check that wrote it. */
  command: string;
  kind: RunCheckFileKind;
  /** The path inside the check's artifacts folder. */
  name: string;
  path: string;
}

/** A check's kept folder with an `index.html` at its root: a report, with the route of its page and of its folder as one archive. */
export interface RunReportView {
  attempt: number;
  repo: string;
  index: number;
  /** The command of the check that left it. */
  command: string;
  /** The route that serves its `index.html`. */
  path: string;
  /** The route that serves its whole folder as one zip. */
  archive: string;
}

/** Every file a person can open from a run: its pictures, its attachments and what its checks kept. The files route answers with it. @public */
export interface RunFilesView {
  images: RunImageView[];
  attachments: AttachmentRef[];
  checkFiles: RunCheckFileView[];
  /** The kept folders that are reports, the newest attempt first. */
  reports: RunReportView[];
}

/** One check of a run, as its kept folder is named. */
export interface CheckFolderAt {
  attempt: number;
  repo: string;
  index: number;
}

/** The route that serves a check's kept folder as one archive. Each part is encoded. */
export function archiveRoute(key: string, at: CheckFolderAt): string {
  return ['', 'runs', key, 'check-files', String(at.attempt), at.repo, String(at.index), 'archive']
    .map((part) => encodeURIComponent(part))
    .join('/');
}

/** What a report's own files may do: run scripts and show dialogs and downloads, with no origin of the dashboard's. */
export const REPORT_SANDBOX = 'allow-scripts allow-modals allow-downloads';

/**
 * The policy every served file carries, so a report opened on its own is as isolated as one in the page's frame: sandboxed
 * to an origin of its own, and allowed to load only its own files and data, never an address out.
 */
export const REPORT_POLICY = [
  `sandbox ${REPORT_SANDBOX}`,
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' data: blob:",
  "style-src 'self' 'unsafe-inline' data:",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src 'self' blob: data:",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ');

/** The route that serves one file of an owner's folder. Each segment is encoded, so a name cannot leave its folder. */
export function fileRoute(owner: string, folder: 'attachments' | 'images', name: string): string {
  return ['', 'files', owner, folder, ...name.split('/')].map((segment) => encodeURIComponent(segment)).join('/');
}
