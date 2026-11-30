import type { AttachmentRef } from './attachments';

/** What a picture of a run is: a reference the task came with, a mockup the plan drew, or a screenshot of a page. */
export type RunImageKind = 'reference' | 'mockup' | 'screenshot';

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
  path: string;
}

/** Every file a person can open from a run: its pictures and its attachments. The files route answers with it. @public */
export interface RunFilesView {
  images: RunImageView[];
  attachments: AttachmentRef[];
}

/** The route that serves one file of an owner's folder. Each segment is encoded, so a name cannot leave its folder. */
export function fileRoute(owner: string, folder: 'attachments' | 'images', name: string): string {
  return ['', 'files', owner, folder, ...name.split('/')].map((segment) => encodeURIComponent(segment)).join('/');
}
