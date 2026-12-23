import type { RunImageView } from '../../contract/documents/run-files';
import type { EnvironmentConfig } from '../image/manifest-types';

export interface CaptureInput {
  key: string;
  /** `plan`, `implement` or `checks`. */
  step: string;
  /** The visit or attempt number, as text. */
  round: string;
  environment: EnvironmentConfig;
  /** Host path of the run's worktree. */
  tree: string;
}

export interface CapturePagesInput extends CaptureInput {
  /** The names of the pages to capture. */
  pages: string[];
}

export interface RenderMockupInput extends CaptureInput {
  screen: string;
  /** Repository-relative path of the HTML file. */
  html: string;
  kind: 'mockup' | 'reference';
}

export interface RenderDrawingInput extends CaptureInput {
  /** The page whose sizes the drawing is rendered at; the default sizes when the screens lack the page. */
  page: string;
  /** The file stem of the drawing, `<page>` or `<page>--<state>`: it names the PNGs and is the screen of each image. */
  name: string;
  /** Absolute host path of the HTML file of the drawing, in the run's images folder. */
  htmlFile: string;
}

/** `ok: false` means the page rendered and failed; the log says why. An unreachable renderer throws instead. */
export interface CaptureResult {
  ok: boolean;
  images: RunImageView[];
  log: string;
}

/** The one way to get a picture of a screen. */
export interface ScreenCapture {
  capturePages(input: CapturePagesInput): Promise<CaptureResult>;
  renderMockup(input: RenderMockupInput): Promise<CaptureResult>;
  renderDrawing(input: RenderDrawingInput): Promise<CaptureResult>;
}
