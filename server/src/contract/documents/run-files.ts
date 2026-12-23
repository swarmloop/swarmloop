import type { AttachmentRef } from './attachments';

/** What a picture of a run is: a reference the task came with, a mockup or a drawing the plan made, or a screenshot of a page. */
export type RunImageKind = 'reference' | 'mockup' | 'drawing' | 'screenshot';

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

/** What a file a check kept is: a picture, a video or a trace, told by its extension. @public */
export type RunCheckFileKind = 'image' | 'video' | 'trace';

/** One file a check kept from its artifacts folder, with the route that serves it. */
export interface RunCheckFileView {
  attempt: number;
  repo: string;
  /** The command of the check that wrote it. */
  command: string;
  kind: RunCheckFileKind;
  /** The path inside the check's artifacts folder. */
  name: string;
  path: string;
}

/** Every file a person can open from a run: its pictures, its attachments and what its checks kept. The files route answers with it. @public */
export interface RunFilesView {
  images: RunImageView[];
  attachments: AttachmentRef[];
  checkFiles: RunCheckFileView[];
}

/** The route that serves one file of an owner's folder. Each segment is encoded, so a name cannot leave its folder. */
export function fileRoute(owner: string, folder: 'attachments' | 'images', name: string): string {
  return ['', 'files', owner, folder, ...name.split('/')].map((segment) => encodeURIComponent(segment)).join('/');
}
