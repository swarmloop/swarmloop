import { Injectable } from '@nestjs/common';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import type { RunImageView } from '../../../contract/documents/run-files';
import type { EnvironmentConfig } from '../../../environment/image/manifest-types';

export const SCREEN_CAPTURE = Symbol('SCREEN_CAPTURE');

interface CaptureInput {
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
}

/** Stands in until the renderer is bound: a call fails with the reason. */
@Injectable()
export class UnsetScreenCapture implements ScreenCapture {
  capturePages(): Promise<CaptureResult> {
    return Promise.reject(new SwarmloopError('the renderer is not set up'));
  }

  renderMockup(): Promise<CaptureResult> {
    return Promise.reject(new SwarmloopError('the renderer is not set up'));
  }
}
